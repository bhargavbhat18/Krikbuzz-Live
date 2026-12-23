import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createApp } from './app.ts';
import { TEAMS, type Ball, type Outcome } from './cricket.ts';
import {
  buildWicketPushPayload,
  createPushNotifier,
  pushSubscriptionSchema,
  type StoredPushSubscription,
} from './push.ts';
import type { DbClientLike, PoolLike } from './simulator.ts';

const TEST_SECRET = 'test-jwt-secret-that-is-long-enough-32';

class PushTestPool implements PoolLike {
  balls: { match_id: string; seq: number; data: Ball }[] = [];
  subscriptions = new Map<string, StoredPushSubscription & { match_id: string; user_id: number | null }>();
  private lockQueue: Promise<void> = Promise.resolve();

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
          this.lockQueue = new Promise<void>((r) => {
            unlock = r;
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
    if (sql.startsWith('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq')) {
      return {
        rows: this.balls
          .filter((b) => b.match_id === values[0] && b.seq > (values[1] as number))
          .sort((a, b) => a.seq - b.seq)
          .map((b) => ({ data: b.data })),
      };
    }
    if (sql.startsWith("SELECT data FROM balls WHERE match_id=$1 AND COALESCE((data->>'cycle')::int, 1)=$2 ORDER BY seq")) {
      return {
        rows: this.balls
          .filter((b) => b.match_id === values[0] && (b.data.cycle ?? 1) === values[1])
          .sort((a, b) => a.seq - b.seq)
          .map((b) => ({ data: b.data })),
      };
    }
    if (sql.startsWith('SELECT data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1')) {
      return {
        rows: this.balls
          .filter((b) => b.match_id === values[0])
          .sort((a, b) => b.seq - a.seq)
          .slice(0, 1)
          .map((b) => ({ data: b.data })),
      };
    }
    if (sql.startsWith('INSERT INTO balls (match_id, seq, data) VALUES')) {
      this.balls.push({
        match_id: values[0] as string,
        seq: values[1] as number,
        data: values[2] as Ball,
      });
      return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO push_subscriptions')) {
      const [match_id, user_id, endpoint, p256dh, auth] = values as [
        string,
        number | null,
        string,
        string,
        string,
      ];
      const existing = this.subscriptions.get(endpoint);
      this.subscriptions.set(endpoint, {
        match_id,
        user_id: user_id ?? existing?.user_id ?? null,
        endpoint,
        p256dh,
        auth,
      });
      return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM push_subscriptions WHERE endpoint = $1')) {
      this.subscriptions.delete(values[0] as string);
      return { rows: [] };
    }
    if (sql.startsWith('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1')) {
      const matchId = values[0] as string;
      return {
        rows: [...this.subscriptions.values()]
          .filter((s) => s.match_id === matchId)
          .map(({ endpoint, p256dh, auth }) => ({ endpoint, p256dh, auth })),
      };
    }
    if (sql.includes('FROM commentary') || sql.startsWith('INSERT INTO commentary')) {
      return { rows: [] };
    }
    if (sql.includes('FROM innings_summaries') || sql.startsWith('INSERT INTO innings_summaries')) {
      return { rows: [] };
    }
    if (sql.includes('FROM predictions') || sql.startsWith('UPDATE predictions')) {
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in PushTestPool: ${sql}`);
  }
}

function makeBall(overrides: Partial<Ball> = {}): Ball {
  return {
    type: 'ball',
    seq: 1,
    cycle: 1,
    innings: 1,
    legalBalls: 1,
    runs: 0,
    wickets: 1,
    target: null,
    extra: null,
    wicket: true,
    over: 0,
    ball: 1,
    runRate: 0,
    battingTeam: TEAMS[0].name,
    bowlingTeam: TEAMS[1].name,
    striker: TEAMS[0].players[0],
    nonStriker: TEAMS[0].players[1],
    bowler: TEAMS[1].players[5],
    runsOffBat: 0,
    extraRuns: 0,
    extraType: null,
    dismissalType: 'bowled',
    playerOut: TEAMS[0].players[0],
    ...overrides,
  };
}

test('pushSubscriptionSchema rejects insecure non-local URLs and accepts valid HTTPS endpoints', () => {
  const valid = pushSubscriptionSchema.safeParse({
    endpoint: 'https://push.example.com/sub/abc123',
    keys: { p256dh: 'valid-p256dh-key-1234', auth: 'valid-auth-1234' },
  });
  assert.equal(valid.success, true);

  const localValid = pushSubscriptionSchema.safeParse({
    endpoint: 'http://localhost:8080/push/test',
    keys: { p256dh: 'valid-p256dh-key-1234', auth: 'valid-auth-1234' },
  });
  assert.equal(localValid.success, true);

  const badHttp = pushSubscriptionSchema.safeParse({
    endpoint: 'http://evil.example.com/push',
    keys: { p256dh: 'valid-p256dh-key-1234', auth: 'valid-auth-1234' },
  });
  assert.equal(badHttp.success, false);

  const badUrl = pushSubscriptionSchema.safeParse({
    endpoint: 'not-a-url',
    keys: { p256dh: 'valid-p256dh-key-1234', auth: 'valid-auth-1234' },
  });
  assert.equal(badUrl.success, false);
});

test('createPushNotifier skips non-wickets, sends wicket payloads, and removes expired 404/410 subscriptions', async () => {
  const db = new PushTestPool();
  db.subscriptions.set('https://push.example.com/good', {
    match_id: 'demo',
    user_id: null,
    endpoint: 'https://push.example.com/good',
    p256dh: 'p256dh-good-12345',
    auth: 'auth-good-12345',
  });
  db.subscriptions.set('https://push.example.com/gone-410', {
    match_id: 'demo',
    user_id: null,
    endpoint: 'https://push.example.com/gone-410',
    p256dh: 'p256dh-410-12345',
    auth: 'auth-410-12345',
  });
  db.subscriptions.set('https://push.example.com/missing-404', {
    match_id: 'demo',
    user_id: null,
    endpoint: 'https://push.example.com/missing-404',
    p256dh: 'p256dh-404-12345',
    auth: 'auth-404-12345',
  });
  db.subscriptions.set('https://push.example.com/temp-500', {
    match_id: 'demo',
    user_id: null,
    endpoint: 'https://push.example.com/temp-500',
    p256dh: 'p256dh-500-12345',
    auth: 'auth-500-12345',
  });

  const sentTo: { endpoint: string; payload: string }[] = [];
  const notifier = createPushNotifier({
    db,
    publicKey: 'test-public-key',
    sendFn: async (sub, payload) => {
      if (sub.endpoint.endsWith('410')) {
        throw Object.assign(new Error('Gone'), { statusCode: 410 });
      }
      if (sub.endpoint.endsWith('404')) {
        throw Object.assign(new Error('Not Found'), { statusCode: 404 });
      }
      if (sub.endpoint.endsWith('500')) {
        throw Object.assign(new Error('Server Error'), { statusCode: 500 });
      }
      sentTo.push({ endpoint: sub.endpoint, payload });
    },
  });

  // Non-wicket sends nothing.
  const nonWicketRes = await notifier.notifyWicket('demo', makeBall({ wicket: false, runs: 4, wickets: 0, runsOffBat: 4, dismissalType: null, playerOut: null }));
  assert.deepEqual(nonWicketRes, { sent: 0, removed: 0 });
  assert.equal(sentTo.length, 0);

  // Wicket sends to valid subscriber, removes 404/410, keeps 500 for retry.
  const wicketBall = makeBall();
  const res = await notifier.notifyWicket('demo', wicketBall);
  assert.deepEqual(res, { sent: 1, removed: 2 });
  assert.equal(sentTo.length, 1);
  assert.equal(sentTo[0].endpoint, 'https://push.example.com/good');
  assert.deepEqual(JSON.parse(sentTo[0].payload), buildWicketPushPayload('demo', wicketBall));
  assert.equal(db.subscriptions.has('https://push.example.com/good'), true);
  assert.equal(db.subscriptions.has('https://push.example.com/temp-500'), true);
  assert.equal(db.subscriptions.has('https://push.example.com/gone-410'), false);
  assert.equal(db.subscriptions.has('https://push.example.com/missing-404'), false);
});

test('push routes return 503 when disabled and 201/400/200 when enabled', async () => {
  const db = new PushTestPool();
  const disabledApp = createApp({
    db,
    jwtSecret: TEST_SECRET,
    pushNotifier: createPushNotifier({ db }),
    commentaryGenerator: async (_m, ball) => ({ line: `${ball.runsOffBat}`, source: 'template' }),
    summaryGenerator: async () => ({ summary: 'Done', highlights: ['a', 'b', 'c'], source: 'template' }),
  });

  await new Promise<void>((r) => disabledApp.server.listen(0, r));
  const disabledBase = `http://127.0.0.1:${(disabledApp.server.address() as AddressInfo).port}`;
  try {
    const keyRes = await fetch(`${disabledBase}/api/push/public-key`);
    assert.equal(keyRes.status, 200);
    assert.deepEqual(await keyRes.json(), { enabled: false, publicKey: null });

    const subRes = await fetch(`${disabledBase}/api/matches/demo/push/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'https://push.example.com/sub/1',
        keys: { p256dh: 'valid-p256dh-key-1234', auth: 'valid-auth-1234' },
      }),
    });
    assert.equal(subRes.status, 503);
  } finally {
    await new Promise<void>((r) => disabledApp.server.close(() => r()));
    disabledApp.wss.close();
  }

  const enabledApp = createApp({
    db,
    jwtSecret: TEST_SECRET,
    pushNotifier: createPushNotifier({
      db,
      publicKey: 'demo-vapid-public-key',
      sendFn: async () => undefined,
    }),
    commentaryGenerator: async (_m, ball) => ({ line: `${ball.runsOffBat}`, source: 'template' }),
    summaryGenerator: async () => ({ summary: 'Done', highlights: ['a', 'b', 'c'], source: 'template' }),
  });

  await new Promise<void>((r) => enabledApp.server.listen(0, r));
  const enabledBase = `http://127.0.0.1:${(enabledApp.server.address() as AddressInfo).port}`;
  try {
    const keyRes = await fetch(`${enabledBase}/api/push/public-key`);
    assert.equal(keyRes.status, 200);
    assert.deepEqual(await keyRes.json(), { enabled: true, publicKey: 'demo-vapid-public-key' });

    const badRes = await fetch(`${enabledBase}/api/matches/demo/push/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: 'http://insecure.example.com/x', keys: { p256dh: '1234567890', auth: '12345678' } }),
    });
    assert.equal(badRes.status, 400);

    const okRes = await fetch(`${enabledBase}/api/matches/demo/push/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'https://push.example.com/sub/1',
        keys: { p256dh: 'valid-p256dh-key-1234', auth: 'valid-auth-1234' },
      }),
    });
    assert.equal(okRes.status, 201);
    assert.equal(db.subscriptions.size, 1);

    const delRes = await fetch(`${enabledBase}/api/matches/demo/push/subscribe`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: 'https://push.example.com/sub/1' }),
    });
    assert.equal(delRes.status, 200);
    assert.equal(db.subscriptions.size, 0);
  } finally {
    await new Promise<void>((r) => enabledApp.server.close(() => r()));
    enabledApp.wss.close();
  }
});

test('slow wicket push notifier never delays WebSocket ball broadcast', async () => {
  const db = new PushTestPool();
  let pushFinished = false;
  const appObj = createApp({
    db,
    jwtSecret: TEST_SECRET,
    nextOutcome: (): Outcome => ({ runs: 0, extra: null, wicket: true, dismissalType: 'bowled' }),
    commentaryGenerator: async (_m, ball) => ({ line: `${ball.runsOffBat}`, source: 'template' }),
    summaryGenerator: async () => ({ summary: 'Done', highlights: ['a', 'b', 'c'], source: 'template' }),
    pushNotifier: {
      enabled: true,
      publicKey: 'demo-key',
      notifyWicket: async () => {
        await new Promise((r) => setTimeout(r, 180));
        pushFinished = true;
        return { sent: 1, removed: 0 };
      },
    },
  });

  await new Promise<void>((r) => appObj.server.listen(0, r));
  const port = (appObj.server.address() as AddressInfo).port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    const startMs = Date.now();
    const ballReceived = new Promise<Ball>((resolve) => {
      ws.on('message', (raw) => {
        const parsed = JSON.parse(String(raw));
        if (parsed.type === 'ball') resolve(parsed as Ball);
      });
    });

    await appObj.simulateBall('demo');
    const ball = await ballReceived;
    const elapsedMs = Date.now() - startMs;

    assert.equal(ball.wicket, true);
    assert.equal(pushFinished, false, 'ball must arrive before slow push completes');
    assert.ok(elapsedMs < 150, `expected fast WS delivery (<150ms), got ${elapsedMs}ms`);

    // Allow background promise to settle cleanly before closing.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(pushFinished, true);
  } finally {
    ws.close();
    await new Promise<void>((r) => appObj.server.close(() => r()));
    appObj.wss.close();
  }
});
