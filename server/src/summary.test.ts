import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createApp, MATCH } from './app.ts';
import { apply, nextState, start, TEAMS, type Ball, type Outcome } from './cricket.ts';
import {
  computeInningsFacts,
  createInningsSummaryGenerator,
  factCheckInningsSummary,
  templateInningsSummary,
  type SummaryMessage,
} from './summary.ts';
import type { DbClientLike, PoolLike } from './simulator.ts';

const TEST_SECRET = 'test-jwt-secret-that-is-long-enough-32';

type SummaryRow = {
  match_id: string;
  cycle: number;
  innings: number;
  batting_team: string;
  bowling_team: string;
  summary: string;
  highlights: string[];
  source: 'ai' | 'template';
  created_at: Date;
};

class SummaryTestPool implements PoolLike {
  balls: { match_id: string; seq: number; data: Ball }[] = [];
  summaries: SummaryRow[] = [];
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
    if (sql.startsWith('SELECT 1 FROM innings_summaries')) {
      const [matchId, cycle, innings] = values as [string, number, number];
      const found = this.summaries.some(
        (s) => s.match_id === matchId && s.cycle === cycle && s.innings === innings,
      );
      return { rows: found ? [{ '?column?': 1 }] : [] };
    }
    if (sql.startsWith('INSERT INTO innings_summaries')) {
      const [match_id, cycle, innings, batting_team, bowling_team, summary, highlightsJson, source] =
        values as [string, number, number, string, string, string, string, 'ai' | 'template'];
      if (
        this.summaries.some(
          (s) => s.match_id === match_id && s.cycle === cycle && s.innings === innings,
        )
      ) {
        return { rows: [] };
      }
      const row: SummaryRow = {
        match_id,
        cycle,
        innings,
        batting_team,
        bowling_team,
        summary,
        highlights: JSON.parse(highlightsJson),
        source,
        created_at: new Date(),
      };
      this.summaries.push(row);
      return { rows: [row] };
    }
    if (sql.startsWith('SELECT match_id, cycle, innings, batting_team')) {
      const [matchId, limit] = values as [string, number];
      return {
        rows: this.summaries
          .filter((s) => s.match_id === matchId)
          .sort((a, b) => b.cycle - a.cycle || b.innings - a.innings)
          .slice(0, limit),
      };
    }
    if (
      sql.startsWith('UPDATE predictions SET') ||
      sql.startsWith('INSERT INTO commentary') ||
      sql.startsWith('SELECT match_id, seq, line, source FROM commentary')
    ) {
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in SummaryTestPool: ${sql}`);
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

test('computeInningsFacts, templateInningsSummary, and factCheckInningsSummary verify exact stats and 3 highlights', () => {
  const balls = buildBalls([
    { runs: 6, extra: null, wicket: false },
    { runs: 4, extra: null, wicket: false },
    { runs: 1, extra: null, wicket: false }, // A: 11, swap to B
    { runs: 1, extra: 'wide', wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: true, dismissalType: 'bowled' }, // over 0 ends: 12/1
    ...Array.from({ length: 9 }, () => ({
      runs: 0,
      extra: null as null,
      wicket: true,
      dismissalType: 'caught' as const,
    })),
  ]);

  const facts = computeInningsFacts(balls, 1, 1, 'demo')!;
  assert.equal(facts.total, 12);
  assert.equal(facts.wickets, 10);
  assert.equal(facts.topScorers[0].player, TEAMS[0].players[0]);
  assert.equal(facts.topScorers[0].runs, 11);
  assert.equal(facts.bigOvers[0].displayOver, 1);
  assert.equal(facts.bigOvers[0].runs, 12);

  const tpl = templateInningsSummary(facts);
  assert.equal(tpl.highlights.length, 3);
  assert.equal(factCheckInningsSummary(tpl, facts).ok, true);

  // Reject wrong number of highlights
  assert.equal(
    factCheckInningsSummary({ summary: tpl.summary, highlights: ['a', 'b'] as any }, facts).ok,
    false,
  );
  // Reject hallucinated number
  assert.equal(
    factCheckInningsSummary(
      { summary: 'Team scored 999 runs.', highlights: tpl.highlights },
      facts,
    ).ok,
    false,
  );
  // Reject uninvolved player name
  const outsider = TEAMS[0].players[8];
  assert.equal(
    factCheckInningsSummary(
      { summary: tpl.summary, highlights: [`${outsider} scored 11.`, tpl.highlights[1], tpl.highlights[2]] },
      facts,
    ).ok,
    false,
  );
});

test('createInningsSummaryGenerator uses AI when valid and falls back to template on bad output or missing key', async () => {
  const balls = buildBalls([
    { runs: 4, extra: null, wicket: false },
    ...Array.from({ length: 10 }, () => ({
      runs: 0,
      extra: null as null,
      wicket: true,
      dismissalType: 'bowled' as const,
    })),
  ]);
  const facts = computeInningsFacts(balls, 1, 1, 'demo')!;

  const noKey = createInningsSummaryGenerator({});
  const rNoKey = await noKey(facts);
  assert.equal(rNoKey.source, 'template');
  assert.equal(rNoKey.highlights.length, 3);

  const badAi = createInningsSummaryGenerator({
    groqApiKey: 'fake-key',
    provider: 'groq',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'Scored 777 runs!',
                  highlights: ['one', 'two', 'three'],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      ),
  });
  const rBad = await badAi(facts);
  assert.equal(rBad.source, 'template');

  const tpl = templateInningsSummary(facts);
  const goodAi = createInningsSummaryGenerator({
    groqApiKey: 'fake-key',
    provider: 'groq',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(tpl) } }],
        }),
        { status: 200 },
      ),
  });
  const rGood = await goodAi(facts);
  assert.equal(rGood.source, 'ai');
  assert.equal(rGood.highlights.length, 3);
});

test('innings end triggers non-blocking summary broadcast, saves once with no duplicates, and GET /summaries serves it', async () => {
  const db = new SummaryTestPool();
  let summaryCalls = 0;
  const events: { type: string; seq?: number; at: number; payload?: any }[] = [];

  const outcomes: Outcome[] = Array.from({ length: 10 }, () => ({
    runs: 0,
    extra: null as null,
    wicket: true,
    dismissalType: 'bowled' as const,
  }));
  let i = 0;

  const inst = createApp({
    db,
    jwtSecret: TEST_SECRET,
    authRateLimitMax: 100,
    nextOutcome: () => outcomes[i++] ?? { runs: 0, extra: null, wicket: false },
    commentaryGenerator: async (_m, b) => ({ line: `Ball ${b.seq}`, source: 'template' }),
    summaryGenerator: async (facts) => {
      summaryCalls += 1;
      await new Promise((r) => setTimeout(r, 150)); // slow AI call must NOT block the 10th ball
      return { ...templateInningsSummary(facts), source: 'ai' };
    },
  });

  await new Promise<void>((r) => inst.server.listen(0, r));
  const { port } = inst.server.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${MATCH}&since=0`);
  ws.on('message', (m) => {
    const parsed = JSON.parse(m.toString());
    events.push({ type: parsed.type, seq: parsed.seq, at: performance.now(), payload: parsed });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    for (let b = 0; b < 9; b += 1) {
      await inst.simulateBall(MATCH);
    }
    assert.equal(summaryCalls, 0);

    const t0 = performance.now();
    await inst.simulateBall(MATCH); // 10th wicket ends innings 1!
    await new Promise((r) => setTimeout(r, 40));

    // Ball 10 arrived immediately, NOT blocked by the 150ms summary call.
    const ball10 = events.find((e) => e.type === 'ball' && e.seq === 10);
    assert.ok(ball10);
    assert.ok(ball10.at - t0 < 120);
    assert.equal(events.some((e) => e.type === 'summary'), false);

    // Wait for summary to finish saving and broadcasting.
    await new Promise((r) => setTimeout(r, 250));
    const summaryEvents = events.filter((e) => e.type === 'summary');
    assert.equal(summaryEvents.length, 1);
    const s = summaryEvents[0].payload as SummaryMessage;
    assert.equal(s.cycle, 1);
    assert.equal(s.innings, 1);
    assert.equal(s.source, 'ai');
    assert.equal(s.highlights.length, 3);

    // Re-running after a restart must NOT call AI again, insert a duplicate, or re-broadcast.
    await inst.generateAndBroadcastSummary(MATCH, 1, 1);
    assert.equal(summaryCalls, 1);
    assert.equal(db.summaries.length, 1);
    assert.equal(events.filter((e) => e.type === 'summary').length, 1);

    // GET /api/matches/:id/summaries serves the saved summary.
    const res = await fetch(`http://127.0.0.1:${port}/api/matches/${MATCH}/summaries`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { matchId: string; summaries: SummaryMessage[] };
    assert.equal(body.summaries.length, 1);
    assert.equal(body.summaries[0].innings, 1);
    assert.equal(body.summaries[0].highlights.length, 3);

    const badRes = await fetch(`http://127.0.0.1:${port}/api/matches/bad%20id/summaries`);
    assert.equal(badRes.status, 400);
  } finally {
    ws.close();
    for (const c of inst.wss.clients) c.close();
    await new Promise<void>((r) => inst.wss.close(() => r()));
    await new Promise<void>((r) => inst.server.close(() => r()));
  }
});
