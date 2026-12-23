import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp, MATCH } from './app.ts';
import type { Ball, Outcome } from './cricket.ts';
import {
  bucketForRuns,
  computeOverRuns,
  PREDICTION_BUCKETS,
  scorePrediction,
} from './predictions.ts';
import type { DbClientLike, PoolLike } from './simulator.ts';

const TEST_SECRET = 'test-jwt-secret-that-is-long-enough-32';

type UserRow = {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  role: 'fan' | 'admin';
};

type PredictionRow = {
  id: number;
  user_id: number;
  match_id: string;
  cycle: number;
  innings: number;
  over_num: number;
  bucket: '0-5' | '6-10' | '11+';
  status: 'pending' | 'scored' | 'void';
  actual_runs: number | null;
  points: number | null;
};

class PredictionTestPool implements PoolLike {
  users: UserRow[] = [];
  balls: { match_id: string; seq: number; data: Ball }[] = [];
  predictions: PredictionRow[] = [];
  private nextUserId = 1;
  private nextPredId = 1;
  private lockQueue: Promise<void> = Promise.resolve();
  private delayMs: number;

  constructor(delayMs = 0) {
    this.delayMs = delayMs;
  }

  private async maybeDelay() {
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
  }

  async connect(): Promise<DbClientLike & { release: () => void }> {
    let unlock: (() => void) | null = null;
    return {
      query: async (text: string, values: unknown[] = []) => {
        const sql = text.replace(/\s+/g, ' ').trim();
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          if (sql !== 'BEGIN' && unlock) {
            unlock();
            unlock = null;
          }
          return { rows: [] };
        }
        if (sql.startsWith('SELECT pg_advisory_xact_lock(')) {
          const prev = this.lockQueue;
          this.lockQueue = new Promise<void>((resolve) => {
            unlock = resolve;
          });
          await prev;
          return { rows: [] };
        }
        return this.query(text, values);
      },
      release: () => {
        if (unlock) {
          unlock();
          unlock = null;
        }
      },
    };
  }

  async query(text: string, values: unknown[] = []): Promise<{ rows: any[] }> {
    const sql = text.replace(/\s+/g, ' ').trim();

    if (sql.startsWith('INSERT INTO users (name, email, password_hash) VALUES')) {
      const [name, email, password_hash] = values as [string, string, string];
      if (this.users.some((u) => u.email === email)) {
        throw Object.assign(new Error('duplicate email'), { code: '23505' });
      }
      const user: UserRow = { id: this.nextUserId++, name, email, password_hash, role: 'fan' };
      this.users.push(user);
      return { rows: [{ id: user.id, name: user.name, email: user.email, role: user.role }] };
    }

    if (sql.startsWith('SELECT id, name, email, password_hash, role FROM users WHERE email=$1')) {
      const row = this.users.find((u) => u.email === values[0]);
      return { rows: row ? [{ ...row }] : [] };
    }

    if (sql.startsWith('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq')) {
      const [matchId, since] = values as [string, number];
      return {
        rows: this.balls
          .filter((b) => b.match_id === matchId && b.seq > since)
          .sort((a, b) => a.seq - b.seq)
          .map((b) => ({ data: b.data })),
      };
    }

    if (sql.startsWith("SELECT data FROM balls WHERE match_id=$1 AND COALESCE((data->>'cycle')::int, 1)=$2 ORDER BY seq")) {
      const [matchId, cycle] = values as [string, number];
      await this.maybeDelay();
      return {
        rows: this.balls
          .filter((b) => b.match_id === matchId && (b.data.cycle ?? 1) === cycle)
          .sort((a, b) => a.seq - b.seq)
          .map((b) => ({ data: b.data })),
      };
    }

    if (sql.startsWith('SELECT data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1')) {
      const [matchId] = values as [string];
      await this.maybeDelay();
      return {
        rows: this.balls
          .filter((b) => b.match_id === matchId)
          .sort((a, b) => b.seq - a.seq)
          .slice(0, 1)
          .map((b) => ({ data: b.data })),
      };
    }

    if (sql.startsWith('SELECT data FROM balls WHERE match_id=$1 ORDER BY seq')) {
      const [matchId] = values as [string];
      return {
        rows: this.balls
          .filter((b) => b.match_id === matchId)
          .sort((a, b) => a.seq - b.seq)
          .map((b) => ({ data: b.data })),
      };
    }

    if (sql.startsWith('INSERT INTO balls (match_id, seq, data) VALUES')) {
      const [matchId, seq, data] = values as [string, number, Ball];
      await this.maybeDelay();
      if (this.balls.some((b) => b.match_id === matchId && b.seq === seq)) {
        throw Object.assign(new Error('duplicate seq'), { code: '23505' });
      }
      this.balls.push({ match_id: matchId, seq, data });
      return { rows: [] };
    }

    if (sql.startsWith('INSERT INTO predictions (user_id, match_id, cycle, innings, over_num, bucket) VALUES')) {
      const [user_id, match_id, cycle, innings, over_num, bucket] = values as [
        number,
        string,
        number,
        number,
        number,
        PredictionRow['bucket'],
      ];
      await this.maybeDelay();
      const dup = this.predictions.some(
        (p) =>
          p.user_id === user_id &&
          p.match_id === match_id &&
          p.cycle === cycle &&
          p.innings === innings &&
          p.over_num === over_num,
      );
      if (dup) {
        throw Object.assign(new Error('duplicate prediction'), { code: '23505' });
      }
      const row: PredictionRow = {
        id: this.nextPredId++,
        user_id,
        match_id,
        cycle,
        innings,
        over_num,
        bucket,
        status: 'pending',
        actual_runs: null,
        points: null,
      };
      this.predictions.push(row);
      return { rows: [{ ...row }] };
    }

    if (sql.startsWith("UPDATE predictions SET status = 'scored'")) {
      const [matchId, cycle, innings, overNum, actualRuns, actualBucket] = values as [
        string,
        number,
        number,
        number,
        number,
        PredictionRow['bucket'],
      ];
      for (const p of this.predictions) {
        if (
          p.match_id === matchId &&
          p.cycle === cycle &&
          p.innings === innings &&
          p.over_num === overNum &&
          p.status === 'pending'
        ) {
          p.status = 'scored';
          p.actual_runs = actualRuns;
          p.points = scorePrediction(p.bucket, actualBucket === '0-5' ? 0 : actualBucket === '6-10' ? 6 : 11);
        }
      }
      return { rows: [] };
    }

    if (sql.startsWith("UPDATE predictions SET status = 'void'")) {
      const [matchId, cycle, innings, lastPlayedOver] = values as [string, number, number, number];
      for (const p of this.predictions) {
        if (
          p.match_id === matchId &&
          p.cycle === cycle &&
          p.innings === innings &&
          p.over_num > lastPlayedOver &&
          p.status === 'pending'
        ) {
          p.status = 'void';
          p.actual_runs = null;
          p.points = 0;
        }
      }
      return { rows: [] };
    }

    if (sql.startsWith('SELECT id, match_id, cycle, innings, over_num, bucket, status, actual_runs, points FROM predictions')) {
      const [matchId, userId, cycles] = values as [string, number, number[]];
      const rows = this.predictions
        .filter((p) => p.match_id === matchId && p.user_id === userId && cycles.includes(p.cycle))
        .sort((a, b) => b.cycle - a.cycle || b.innings - a.innings || b.over_num - a.over_num)
        .map((p) => ({ ...p }));
      return { rows };
    }

    if (sql.startsWith('SELECT u.name, COALESCE(SUM(p.points), 0)::int AS points FROM predictions p JOIN users u')) {
      const [matchId] = values as [string];
      const totals = new Map<number, { name: string; points: number }>();
      for (const p of this.predictions) {
        if (p.match_id !== matchId || p.status !== 'scored') continue;
        const user = this.users.find((u) => u.id === p.user_id);
        if (!user) continue;
        const entry = totals.get(user.id) ?? { name: user.name, points: 0 };
        entry.points += p.points ?? 0;
        totals.set(user.id, entry);
      }
      const rows = [...totals.values()].sort(
        (a, b) => b.points - a.points || a.name.localeCompare(b.name),
      );
      return { rows };
    }

    if (
      sql.startsWith('INSERT INTO commentary') ||
      sql.startsWith('SELECT match_id, seq, line, source FROM commentary') ||
      sql.includes('innings_summaries')
    ) {
      return { rows: [] };
    }

    throw new Error(`Unexpected SQL in PredictionTestPool: ${sql}`);
  }
}

async function setupServer(outcomes: Outcome[], delayMs = 0) {
  const db = new PredictionTestPool(delayMs);
  let i = 0;
  const nextOutcome = (): Outcome => {
    const o = outcomes[i] ?? { runs: 0, extra: null, wicket: false };
    i += 1;
    return o;
  };
  const instance = createApp({
    db,
    jwtSecret: TEST_SECRET,
    authRateLimitMax: 100,
    nextOutcome,
  });
  await new Promise<void>((r) => instance.server.listen(0, r));
  const { port } = instance.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const signup = async (name: string, email: string) => {
    const res = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, email, password: 'password123' }),
    });
    assert.equal(res.status, 201);
    return ((await res.json()) as { token: string; user: { id: number } }).token;
  };

  const predict = (token: string, body: unknown) =>
    fetch(`${baseUrl}/api/matches/${MATCH}/predictions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });

  const close = async () => {
    instance.stopSimulator();
    for (const c of instance.wss.clients) c.close();
    await new Promise<void>((r) => instance.wss.close(() => r()));
    await new Promise<void>((r) => instance.server.close(() => r()));
  };

  return { db, baseUrl, signup, predict, ...instance, close };
}

test('scorePrediction handles all 9 bucket combinations and extras count in over runs', () => {
  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');
  assert.equal(bucketForRuns(24), '11+');

  const expected = new Map<string, number>([
    ['0-5:0-5', 10],
    ['0-5:6-10', 3],
    ['0-5:11+', 0],
    ['6-10:0-5', 3],
    ['6-10:6-10', 10],
    ['6-10:11+', 3],
    ['11+:0-5', 0],
    ['11+:6-10', 3],
    ['11+:11+', 10],
  ]);

  const samples = { '0-5': 3, '6-10': 8, '11+': 14 } as const;
  for (const pred of PREDICTION_BUCKETS) {
    for (const actual of PREDICTION_BUCKETS) {
      assert.equal(scorePrediction(pred, samples[actual]), expected.get(`${pred}:${actual}`));
    }
  }

  const balls: Partial<Ball>[] = [
    { seq: 1, innings: 1, over: 0, runs: 4, runsOffBat: 4, extraRuns: 0 },
    { seq: 2, innings: 1, over: 0, runs: 5, runsOffBat: 0, extraRuns: 1 },
    { seq: 3, innings: 1, over: 0, runs: 6, runsOffBat: 0, extraRuns: 1 },
  ];
  assert.equal(computeOverRuns(balls, 1, 0), 6);
});

test('predictions require auth, validate input, lock on first wide/noball, reject duplicates and future overs', async () => {
  const srv = await setupServer([
    { runs: 1, extra: 'wide', wicket: false }, // 0.1 Wd -> locks over 0!
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false }, // completes over 0
    { runs: 1, extra: 'noball', wicket: false }, // 1.1 Nb -> locks over 1!
  ]);
  try {
    const token = await srv.signup('Alice', 'alice@example.com');

    // 401 without token
    const noAuth = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/predictions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 0, bucket: '0-5' }),
    });
    assert.equal(noAuth.status, 401);

    // 400 invalid bucket
    assert.equal((await srv.predict(token, { innings: 1, over: 0, bucket: '100+' })).status, 400);

    // 409 future over (only over 0 is open before ball 1)
    assert.equal((await srv.predict(token, { innings: 1, over: 1, bucket: '6-10' })).status, 409);

    // 201 valid prediction for over 0
    const ok = await srv.predict(token, { innings: 1, over: 0, bucket: '0-5' });
    assert.equal(ok.status, 201);

    // 409 duplicate prediction for same user/match/cycle/innings/over
    assert.equal((await srv.predict(token, { innings: 1, over: 0, bucket: '6-10' })).status, 409);

    // Bowl a WIDE as the very first delivery of over 0 -> over 0 is locked immediately!
    await srv.simulateBall(MATCH);
    const token2 = await srv.signup('Bob', 'bob@example.com');
    const lockedByWide = await srv.predict(token2, { innings: 1, over: 0, bucket: '0-5' });
    assert.equal(lockedByWide.status, 409);

    // Over 1 is now open for Bob.
    assert.equal((await srv.predict(token2, { innings: 1, over: 1, bucket: '6-10' })).status, 201);

    // Complete over 0 (6 legal balls); over 1 has no delivery yet -> still open for Alice.
    for (let i = 0; i < 6; i += 1) await srv.simulateBall(MATCH);
    assert.equal((await srv.predict(token, { innings: 1, over: 1, bucket: '0-5' })).status, 201);

    // Bowl a NO-BALL as first delivery of over 1 -> over 1 is locked immediately!
    await srv.simulateBall(MATCH);
    const token3 = await srv.signup('Cara', 'cara@example.com');
    assert.equal((await srv.predict(token3, { innings: 1, over: 1, bucket: '11+' })).status, 409);
  } finally {
    await srv.close();
  }
});

test('simultaneous duplicate predictions and prediction-vs-first-ball races are strictly serialized', async () => {
  const srv = await setupServer(
    [{ runs: 0, extra: null, wicket: false }],
    15, // artificial DB latency to expose races if lock were missing
  );
  try {
    const alice = await srv.signup('Alice', 'alice@example.com');
    const bob = await srv.signup('Bob', 'bob@example.com');

    // Race 1: same user fires 5 identical predictions at once -> exactly 1x 201, 4x 409.
    const dups = await Promise.all(
      Array.from({ length: 5 }, () => srv.predict(alice, { innings: 1, over: 0, bucket: '0-5' })),
    );
    const dupStatuses = dups.map((r) => r.status).sort();
    assert.deepEqual(dupStatuses, [201, 409, 409, 409, 409]);

    // Race 2: Bob predicts over 0 simultaneously while the first ball of over 0 is bowled.
    // Either Bob commits BEFORE ball 1 (status 201), OR ball 1 commits FIRST (status 409).
    const [bobRes] = await Promise.all([
      srv.predict(bob, { innings: 1, over: 0, bucket: '6-10' }),
      srv.simulateBall(MATCH),
    ]);
    assert.ok(bobRes.status === 201 || bobRes.status === 409);

    // After the race resolves, ball 1 is definitely stored -> any new prediction for over 0 MUST be 409.
    const cara = await srv.signup('Cara', 'cara@example.com');
    assert.equal((await srv.predict(cara, { innings: 1, over: 0, bucket: '11+' })).status, 409);
  } finally {
    await srv.close();
  }
});

test('scoring includes extras, avoids double-scoring after restart, and leaderboard hides emails with tie ranks', async () => {
  const srv = await setupServer([
    { runs: 4, extra: null, wicket: false },
    { runs: 1, extra: 'wide', wicket: false },
    { runs: 1, extra: 'noball', wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
  ]);
  try {
    const alice = await srv.signup('Alice', 'alice@secret.local');
    const bob = await srv.signup('Bob', 'bob@secret.local');
    const cara = await srv.signup('Cara', 'cara@secret.local');
    const dan = await srv.signup('Dan', 'dan@secret.local');

    // Over 0 total = 4 + 1 (wd) + 1 (nb) = 6 -> bucket '6-10'
    await srv.predict(alice, { innings: 1, over: 0, bucket: '6-10' }); // exact -> 10
    await srv.predict(bob, { innings: 1, over: 0, bucket: '6-10' }); // exact -> 10 (tied #1)
    await srv.predict(cara, { innings: 1, over: 0, bucket: '0-5' }); // neighbouring -> 3 (rank 3)
    await srv.predict(dan, { innings: 1, over: 0, bucket: '11+' }); // neighbouring -> 3 (rank 3)

    // Complete over 0 (6 legal + 2 extras = 8 deliveries).
    for (let i = 0; i < 8; i += 1) await srv.simulateBall(MATCH);

    // Simulate multiple restarts calling reconcileMatch -> must NEVER double-score!
    await srv.reconcileMatch(MATCH);
    await srv.reconcileMatch(MATCH);

    const boardRes = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/leaderboard`);
    assert.equal(boardRes.status, 200);
    const body = (await boardRes.json()) as {
      leaderboard: { rank: number; name: string; points: number; email?: string }[];
    };
    assert.deepEqual(body.leaderboard, [
      { rank: 1, name: 'Alice', points: 10 },
      { rank: 1, name: 'Bob', points: 10 },
      { rank: 3, name: 'Cara', points: 3 },
      { rank: 3, name: 'Dan', points: 3 },
    ]);
    for (const row of body.leaderboard) {
      assert.equal('email' in row, false);
    }
  } finally {
    await srv.close();
  }
});

test('mid-over innings end scores partial over, voids unstarted over, and match loop advances cycle', async () => {
  // 10 wickets end innings 1 mid-over (over 1, ball 1.4), then 10 wickets end innings 2 in over 1.
  const midOverOutcomes: Outcome[] = [
    // Over 0: 6 wickets (all 0 runs, 6 legal balls)
    ...Array.from({ length: 6 }, () => ({
      runs: 0,
      extra: null as null,
      wicket: true,
      dismissalType: 'bowled' as const,
    })),
    // Over 1: 6 runs (1.1), 4 wickets (1.2..1.5) -> innings 1 ends MID-OVER (legalBalls=10)!
    { runs: 6, extra: null, wicket: false },
    ...Array.from({ length: 4 }, () => ({
      runs: 0,
      extra: null as null,
      wicket: true,
      dismissalType: 'caught' as const,
    })),
    // Innings 2: over 0 has 6 wickets, over 1 has 1 run (target is 7, so innings 2 ends mid-over at 7? Wait: 6 wkts in over 0, 4 wkts in over 1)
    ...Array.from({ length: 6 }, () => ({
      runs: 0,
      extra: null as null,
      wicket: true,
      dismissalType: 'lbw' as const,
    })),
    ...Array.from({ length: 4 }, () => ({
      runs: 0,
      extra: null as null,
      wicket: true,
      dismissalType: 'lbw' as const,
    })),
  ];

  const srv = await setupServer(midOverOutcomes);
  try {
    const alice = await srv.signup('Alice', 'alice@example.com');

    // Play over 0 (6 balls)
    for (let i = 0; i < 6; i += 1) await srv.simulateBall(MATCH);

    // Predict over 1 before it starts (will end mid-over with 6 runs -> '6-10'!)
    assert.equal((await srv.predict(alice, { innings: 1, over: 1, bucket: '6-10' })).status, 201);

    // Bowl ball 1.1 (6 runs) -> over 1 is locked, over 2 opens!
    await srv.simulateBall(MATCH);
    // Predict over 2 (will NEVER start because innings ends at 1.5!)
    assert.equal((await srv.predict(alice, { innings: 1, over: 2, bucket: '0-5' })).status, 201);

    // Bowl 4 more wickets -> innings 1 ends mid-over (10 wickets)!
    for (let i = 0; i < 4; i += 1) await srv.simulateBall(MATCH);

    // Verify over 1 was scored (6 runs -> 10 pts) and over 2 was VOIDED (0 pts).
    const pred1 = srv.db.predictions.find((p) => p.innings === 1 && p.over_num === 1)!;
    const pred2 = srv.db.predictions.find((p) => p.innings === 1 && p.over_num === 2)!;
    assert.equal(pred1.status, 'scored');
    assert.equal(pred1.actual_runs, 6);
    assert.equal(pred1.points, 10);
    assert.equal(pred2.status, 'void');
    assert.equal(pred2.points, 0);

    // Open target is now innings 2, over 0!
    const stateRes = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/predictions`, {
      headers: { authorization: `Bearer ${alice}` },
    });
    const stateBody = (await stateRes.json()) as { openOver: { cycle: number; innings: number; over: number } };
    assert.deepEqual(stateBody.openOver, { cycle: 1, innings: 2, over: 0 });

    // Finish innings 2 -> match loops to cycle 2, innings 1, over 0!
    for (let i = 0; i < 10; i += 1) await srv.simulateBall(MATCH);

    const loopStateRes = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/predictions`);
    const loopState = (await loopStateRes.json()) as { openOver: { cycle: number; innings: number; over: number } };
    assert.deepEqual(loopState.openOver, { cycle: 2, innings: 1, over: 0 });

    // Alice can predict (innings 1, over 0) again because the server sets cycle=2!
    const cycle2Pred = await srv.predict(alice, { innings: 1, over: 0, bucket: '0-5' });
    assert.equal(cycle2Pred.status, 201);
    const cycle2Body = (await cycle2Pred.json()) as { prediction: { cycle: number } };
    assert.equal(cycle2Body.prediction.cycle, 2);
  } finally {
    await srv.close();
  }
});

test('restart reconciliation scores pending predictions left unscored before restart', async () => {
  const srv = await setupServer([
    { runs: 6, extra: null, wicket: false },
    { runs: 6, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
  ]);
  try {
    const alice = await srv.signup('Alice', 'alice@example.com');
    assert.equal((await srv.predict(alice, { innings: 1, over: 0, bucket: '11+' })).status, 201);

    for (let i = 0; i < 6; i += 1) await srv.simulateBall(MATCH);

    // Simulate a crash where scoring never committed (force status back to pending).
    srv.db.predictions[0].status = 'pending';
    srv.db.predictions[0].actual_runs = null;
    srv.db.predictions[0].points = null;

    await srv.reconcileMatch(MATCH);
    assert.equal(srv.db.predictions[0].status, 'scored');
    assert.equal(srv.db.predictions[0].actual_runs, 12);
    assert.equal(srv.db.predictions[0].points, 10);

    // Calling reconcileMatch again must not change points.
    await srv.reconcileMatch(MATCH);
    assert.equal(srv.db.predictions[0].points, 10);
  } finally {
    await srv.close();
  }
});
