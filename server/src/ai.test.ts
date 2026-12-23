import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createApp, MATCH } from './app.ts';
import { answerMatchQuestion, createAskClassifier, type AskClassifierFn } from './ask.ts';
import {
  createCommentaryGenerator,
  factCheckCommentary,
  templateCommentary,
  type CommentaryMessage,
} from './commentary.ts';
import { apply, nextState, start, TEAMS, type Ball, type Outcome } from './cricket.ts';
import type { DbClientLike, PoolLike } from './simulator.ts';

const TEST_SECRET = 'test-jwt-secret-that-is-long-enough-32';

class AiTestPool implements PoolLike {
  users: { id: number; name: string; email: string; password_hash: string; role: 'fan' | 'admin' }[] = [];
  balls: { match_id: string; seq: number; data: Ball }[] = [];
  commentary: { match_id: string; seq: number; line: string; source: 'ai' | 'template' }[] = [];
  private nextUserId = 1;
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
    if (sql.startsWith('INSERT INTO users (name, email, password_hash) VALUES')) {
      const [name, email, password_hash] = values as [string, string, string];
      const user = { id: this.nextUserId++, name, email, password_hash, role: 'fan' as const };
      this.users.push(user);
      return { rows: [{ id: user.id, name: user.name, email: user.email, role: user.role }] };
    }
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
      this.balls.push({ match_id: values[0] as string, seq: values[1] as number, data: values[2] as Ball });
      return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO commentary')) {
      const [match_id, seq, line, source] = values as [string, number, string, 'ai' | 'template'];
      if (!this.commentary.some((c) => c.match_id === match_id && c.seq === seq)) {
        this.commentary.push({ match_id, seq, line, source });
      }
      return { rows: [] };
    }
    if (sql.startsWith('SELECT match_id, seq, line, source FROM commentary')) {
      const [matchId, since] = values as [string, number];
      return {
        rows: this.commentary
          .filter((c) => c.match_id === matchId && c.seq > since)
          .sort((a, b) => a.seq - b.seq),
      };
    }
    if (sql.startsWith('UPDATE predictions SET') || sql.includes('innings_summaries')) {
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in AiTestPool: ${sql}`);
  }
}

function buildBalls(outcomes: Outcome[]): Ball[] {
  const balls: Ball[] = [];
  let state = start();
  let seq = 1;
  for (const o of outcomes) {
    const ball = apply(state, o, seq++, () => 0);
    balls.push(ball);
    state = nextState(state, ball);
  }
  return balls;
}

test('factCheckCommentary accepts accurate lines and rejects hallucinated numbers, players, or events', () => {
  const ball = apply(start(), { runs: 4, extra: null, wicket: false }, 1, () => 0);

  assert.equal(
    factCheckCommentary(
      `FOUR! ${ball.striker} drives ${ball.bowler} for 4 runs. Score is 4/0.`,
      ball,
    ).ok,
    true,
  );
  // Template must always pass its own fact check.
  assert.equal(factCheckCommentary(templateCommentary(ball), ball).ok, true);

  // Hallucinated number
  assert.equal(
    factCheckCommentary(`${ball.striker} hits 42 runs off ${ball.bowler}!`, ball).ok,
    false,
  );
  // Uninvolved player name
  const outsider = TEAMS[0].players[9];
  assert.equal(
    factCheckCommentary(`FOUR! ${outsider} smashes ${ball.bowler}!`, ball).ok,
    false,
  );
  // False wicket claim on a non-wicket ball
  assert.equal(
    factCheckCommentary(`WICKET! ${ball.striker} is out!`, ball).ok,
    false,
  );
  // False six claim on a four
  assert.equal(
    factCheckCommentary(`SIX! ${ball.striker} sends it over the rope!`, ball).ok,
    false,
  );
});

test('createCommentaryGenerator enforces free-tier RPM budget and falls back to template on bad AI output or error', async () => {
  const dotBall = apply(start(), { runs: 0, extra: null, wicket: false }, 1, () => 0);
  const sixBall = apply(start(), { runs: 6, extra: null, wicket: false }, 2, () => 0);
  let calls = 0;

  const gen = createCommentaryGenerator({
    groqApiKey: 'fake-key',
    maxCallsPerMinute: 2,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        // Hallucinated number -> must fall back to template!
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'He hits 99 runs!' } }] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: `SIX! ${sixBall.striker} blasts ${sixBall.bowler} for 6.` } }],
        }),
        { status: 200 },
      );
    },
  });

  // First call (dotBall) uses 1/2 budget, fails fact check -> template fallback.
  const r1 = await gen('demo', dotBall);
  assert.equal(r1.source, 'template');

  // Second call (dotBall) is non-key and budget already hit 70% reserved threshold -> instant template, no API call!
  const r2 = await gen('demo', dotBall);
  assert.equal(r2.source, 'template');
  assert.equal(calls, 1);

  // Key moment (sixBall) CAN use the reserved budget slot -> AI commentary succeeds!
  const r3 = await gen('demo', sixBall);
  assert.equal(r3.source, 'ai');
  assert.equal(calls, 2);

  // Budget now exhausted (2/2) -> template fallback, no API call!
  const r4 = await gen('demo', sixBall);
  assert.equal(r4.source, 'template');
  assert.equal(calls, 2);
});

test('non-blocking commentary arrives AFTER ball broadcast and replays on reconnect', async () => {
  const db = new AiTestPool();
  const events: { type: string; seq: number; at: number }[] = [];

  const inst = createApp({
    db,
    jwtSecret: TEST_SECRET,
    authRateLimitMax: 100,
    nextOutcome: () => ({ runs: 4, extra: null, wicket: false }),
    commentaryGenerator: async (_matchId, ball) => {
      // Simulate slow AI call (200ms).
      await new Promise((r) => setTimeout(r, 200));
      return {
        line: `FOUR! ${ball.striker} hits ${ball.bowler} for 4. ${ball.runs}/${ball.wickets}.`,
        source: 'ai',
      };
    },
  });

  await new Promise<void>((r) => inst.server.listen(0, r));
  const { port } = inst.server.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${MATCH}&since=0`);

  ws.on('message', (m) => {
    const parsed = JSON.parse(m.toString());
    events.push({ type: parsed.type, seq: parsed.seq, at: performance.now() });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    const startAt = performance.now();
    await inst.simulateBall(MATCH);
    // Ball must arrive quickly (< 100ms), NOT blocked by the 200ms commentary generator!
    await new Promise((r) => setTimeout(r, 50));
    const ballEvent = events.find((e) => e.type === 'ball' && e.seq === 1);
    assert.ok(ballEvent);
    assert.ok(ballEvent.at - startAt < 120);
    assert.equal(events.some((e) => e.type === 'commentary' && e.seq === 1), false);

    // Wait for commentary to finish, save, and broadcast.
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(events.some((e) => e.type === 'commentary' && e.seq === 1));

    // Verify GET /commentary replays saved line.
    const res = await fetch(`http://127.0.0.1:${port}/api/matches/${MATCH}/commentary?since=0`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { commentary: CommentaryMessage[] };
    assert.equal(body.commentary.length, 1);
    assert.equal(body.commentary[0].source, 'ai');

    // Verify WS reconnect replays saved commentary too.
    const replayEvents: any[] = [];
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${MATCH}&since=0`);
    await new Promise<void>((resolve, reject) => {
      ws2.on('message', (m) => {
        replayEvents.push(JSON.parse(m.toString()));
        if (replayEvents.length >= 2) resolve();
      });
      ws2.once('error', reject);
    });
    ws2.close();
    assert.ok(replayEvents.some((e) => e.type === 'ball' && e.seq === 1));
    assert.ok(replayEvents.some((e) => e.type === 'commentary' && e.seq === 1));
  } finally {
    ws.close();
    for (const c of inst.wss.clients) c.close();
    await new Promise<void>((r) => inst.wss.close(() => r()));
    await new Promise<void>((r) => inst.server.close(() => r()));
  }
});

test('answerMatchQuestion handles all 11 query types, ties, no data, unknown player, and unsupported questions', () => {
  // No data
  assert.match(answerMatchQuestion({ type: 'score' }, [], 'demo'), /No deliveries/);

  // Unsupported / predictions / opinions
  assert.match(answerMatchQuestion({ type: 'unsupported' }, [], 'demo'), /cannot make predictions/);

  // Build innings 1 with a tie for top scorer (4 runs each for A and B) + 1 wide + 1 wicket,
  // then start innings 2 to test target & required rate.
  const balls = buildBalls([
    { runs: 4, extra: null, wicket: false }, // A: 4
    { runs: 1, extra: null, wicket: false }, // A: 5, swap to B
    { runs: 4, extra: null, wicket: false }, // B: 4
    { runs: 1, extra: null, wicket: false }, // B: 5, swap to A
    { runs: 1, extra: 'wide', wicket: false }, // +1 extra
    { runs: 0, extra: null, wicket: true, dismissalType: 'bowled' }, // A out
    { runs: 0, extra: null, wicket: false }, // 6th legal ball -> over 0 complete! (total 11, 1 wkt)
    ...Array.from({ length: 9 }, () => ({
      runs: 0,
      extra: null as null,
      wicket: true,
      dismissalType: 'caught' as const,
    })), // innings 1 all out for 11 (target 12)
    { runs: 2, extra: null, wicket: false }, // innings 2 ball 0.1 -> 2/0 chasing 12
  ]);

  assert.match(answerMatchQuestion({ type: 'score' }, balls, 'demo'), /Match 1, Innings 2.*2\/0/);
  assert.match(answerMatchQuestion({ type: 'score', innings: 1 }, balls, 'demo'), /Innings 1.*11\/10/);
  assert.match(answerMatchQuestion({ type: 'run_rate', innings: 1 }, balls, 'demo'), /run rate/i);
  assert.match(answerMatchQuestion({ type: 'top_scorer', innings: 1 }, balls, 'demo'), /Tied top scorers with 5 runs each/);
  assert.match(answerMatchQuestion({ type: 'best_bowler', innings: 1 }, balls, 'demo'), /Best bowler is/);
  assert.match(answerMatchQuestion({ type: 'player_stats', player: TEAMS[0].players[0], innings: 1 }, balls, 'demo'), /5 \(3 balls/);
  assert.match(answerMatchQuestion({ type: 'player_stats', player: 'Virat Kohli' }, balls, 'demo'), /could not find/i);
  assert.match(answerMatchQuestion({ type: 'extras', innings: 1 }, balls, 'demo'), /1 extras \(1 wides, 0 no-balls\)/);
  assert.match(answerMatchQuestion({ type: 'wickets', innings: 1 }, balls, 'demo'), /10 wickets/);
  assert.match(answerMatchQuestion({ type: 'boundaries', innings: 1 }, balls, 'demo'), /2 fours and 0 sixes \(8 boundary runs\)/);
  assert.match(answerMatchQuestion({ type: 'last_over', innings: 1 }, balls, 'demo'), /Over|over/);
  assert.match(answerMatchQuestion({ type: 'target' }, balls, 'demo'), /Target is 12.*need 10 more runs from 119 balls/);
  assert.match(answerMatchQuestion({ type: 'required_rate' }, balls, 'demo'), /Required run rate is 0\.50/);
});

test('POST /api/matches/:id/ask enforces auth (401), validation (400), rate limit (429), AI outage (503), and returns computed answer', async () => {
  const db = new AiTestPool();
  let mode: 'ok' | 'unavailable' = 'ok';
  const classifier: AskClassifierFn = async (q) => {
    if (mode === 'unavailable') return { status: 'unavailable', reason: 'down' };
    if (q.toLowerCase().includes('win')) return { status: 'ok', intent: { type: 'unsupported' } };
    return { status: 'ok', intent: { type: 'score' } };
  };

  // Sanity check createAskClassifier rejects missing keys cleanly.
  assert.equal((await createAskClassifier({})('score')).status, 'unavailable');

  const inst = createApp({
    db,
    jwtSecret: TEST_SECRET,
    authRateLimitMax: 100,
    askClassifier: classifier,
    askRateLimitMax: 2,
    nextOutcome: () => ({ runs: 6, extra: null, wicket: false }),
  });
  await new Promise<void>((r) => inst.server.listen(0, r));
  const { port } = inst.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const signup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Alice', email: 'alice@example.com', password: 'password123' }),
    });
    const token = ((await signup.json()) as { token: string }).token;

    await inst.simulateBall(MATCH);

    // 401 without token
    const noAuth = await fetch(`${baseUrl}/api/matches/${MATCH}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'score?' }),
    });
    assert.equal(noAuth.status, 401);

    // 400 empty question
    const bad = await fetch(`${baseUrl}/api/matches/${MATCH}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: '   ' }),
    });
    assert.equal(bad.status, 400);

    // 200 factual answer
    const ok = await fetch(`${baseUrl}/api/matches/${MATCH}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: 'What is the score?' }),
    });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { answer: string };
    assert.match(body.answer, /6\/0/);

    // 200 polite refusal for prediction
    const refuse = await fetch(`${baseUrl}/api/matches/${MATCH}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: 'Who will win?' }),
    });
    assert.equal(refuse.status, 200);
    assert.match(((await refuse.json()) as { answer: string }).answer, /cannot make predictions/);

    // 429 rate limited (max 2 per minute in this test instance)
    const limited = await fetch(`${baseUrl}/api/matches/${MATCH}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: 'What is the score?' }),
    });
    assert.equal(limited.status, 429);

    // Verify 503 when classifier is unavailable (new user to bypass Alice's limit)
    const bobRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', email: 'bob@example.com', password: 'password123' }),
    });
    const bobToken = ((await bobRes.json()) as { token: string }).token;
    mode = 'unavailable';
    const outage = await fetch(`${baseUrl}/api/matches/${MATCH}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ question: 'What is the score?' }),
    });
    assert.equal(outage.status, 503);
  } finally {
    for (const c of inst.wss.clients) c.close();
    await new Promise<void>((r) => inst.wss.close(() => r()));
    await new Promise<void>((r) => inst.server.close(() => r()));
  }
});
