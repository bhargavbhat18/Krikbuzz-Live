import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createApp } from './app.ts';
import { createInMemoryClusterHub } from './cluster.ts';
import { signToken } from './auth.ts';
import type { Ball, Outcome } from './cricket.ts';
import type { ChatMessage } from './chat.ts';
import type { CommentaryMessage } from './commentary.ts';
import type { SummaryMessage } from './summary.ts';
import type { DbClientLike, PoolLike } from './simulator.ts';

const TEST_SECRET = 'test-jwt-secret-that-is-long-enough-32';

class SharedClusterPool implements PoolLike {
  balls: { match_id: string; seq: number; data: Ball }[] = [];
  chats: { id: number; match_id: string; user_id: number; user_name: string; text: string; created_at: Date }[] = [];
  commentary: CommentaryMessage[] = [];
  summaries: {
    match_id: string;
    cycle: number;
    innings: number;
    batting_team: string;
    bowling_team: string;
    summary: string;
    highlights: string[];
    source: 'ai' | 'template';
    created_at: Date;
  }[] = [];
  private nextChatId = 1;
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
    if (sql.startsWith('SELECT name FROM users WHERE id=$1')) {
      return { rows: [{ name: 'Cluster Fan' }] };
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
      this.balls.push({
        match_id: values[0] as string,
        seq: values[1] as number,
        data: values[2] as Ball,
      });
      return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO chat_messages')) {
      const [match_id, user_id, user_name, textValue] = values as [string, number, string, string];
      const row = {
        id: this.nextChatId++,
        match_id,
        user_id,
        user_name,
        text: textValue,
        created_at: new Date(),
      };
      this.chats.push(row);
      return { rows: [row] };
    }
    if (sql.startsWith('INSERT INTO commentary')) {
      const [matchId, seq, line, source] = values as [string, number, string, 'ai' | 'template'];
      this.commentary.push({ type: 'commentary', matchId, seq, line, source });
      return { rows: [] };
    }
    if (sql.startsWith('SELECT match_id, seq, line, source FROM commentary')) {
      const [matchId, since] = values as [string, number];
      return {
        rows: this.commentary
          .filter((c) => c.matchId === matchId && c.seq > since)
          .map((c) => ({ match_id: c.matchId, seq: c.seq, line: c.line, source: c.source })),
      };
    }
    if (sql.startsWith('SELECT 1 FROM innings_summaries')) {
      const [matchId, cycle, innings] = values as [string, number, number];
      return {
        rows: this.summaries.some(
          (s) => s.match_id === matchId && s.cycle === cycle && s.innings === innings,
        )
          ? [{ '?column?': 1 }]
          : [],
      };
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
      const row = {
        match_id,
        cycle,
        innings,
        batting_team,
        bowling_team,
        summary,
        highlights: JSON.parse(highlightsJson) as string[],
        source,
        created_at: new Date(),
      };
      this.summaries.push(row);
      return { rows: [row] };
    }
    if (sql.includes('FROM predictions') || sql.startsWith('UPDATE predictions')) {
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in SharedClusterPool: ${sql}`);
  }
}

async function openWsCollector(url: string) {
  const ws = new WebSocket(url);
  const balls: Ball[] = [];
  const chats: ChatMessage[] = [];
  const commentary: CommentaryMessage[] = [];
  const summaries: SummaryMessage[] = [];

  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === 'ball') balls.push(msg as Ball);
    else if (msg.type === 'chat') chats.push(msg as ChatMessage);
    else if (msg.type === 'commentary') commentary.push(msg as CommentaryMessage);
    else if (msg.type === 'summary') summaries.push(msg as SummaryMessage);
  });

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  return { ws, balls, chats, commentary, summaries };
}

function assertStrictlySequential(seqs: number[], label: string) {
  assert.ok(seqs.length > 0, `${label}: expected at least 1 ball`);
  for (let i = 1; i < seqs.length; i += 1) {
    assert.equal(seqs[i], seqs[i - 1] + 1, `${label}: gap or duplicate between ${seqs[i - 1]} and ${seqs[i]}`);
  }
}

test('two instances elect one simulator leader, safely take over on stop, and fan out ball/chat/commentary/summary with zero duplicates or gaps', async () => {
  const db = new SharedClusterPool();
  const hub = createInMemoryClusterHub({ leaseTtlMs: 140, leaseRenewIntervalMs: 40 });
  const clusterA = hub.createAdapter('inst-a');
  const clusterB = hub.createAdapter('inst-b');

  // Force wickets every ball so innings 1 ends quickly at 10 wickets and emits a summary.
  const wicketOutcome = (): Outcome => ({ runs: 0, extra: null, wicket: true, dismissalType: 'bowled' });

  const makeInstance = (id: string, cluster: typeof clusterA) =>
    createApp({
      db,
      jwtSecret: TEST_SECRET,
      cluster,
      instanceId: id,
      tickIntervalMs: 35,
      nextOutcome: wicketOutcome,
      chatModerator: async () => ({ status: 'allow' }),
      commentaryGenerator: async (_m, ball) => ({ line: `Seq ${ball.seq}`, source: 'template' }),
      summaryGenerator: async (facts) => ({
        summary: `${facts.battingTeam} scored ${facts.total}/${facts.wickets}.`,
        highlights: [
          `Total ${facts.total}/${facts.wickets}`,
          `Overs ${facts.overs}`,
          `Innings ${facts.innings}`,
        ],
        source: 'template',
      }),
      askClassifier: async () => ({ status: 'ok', intent: { type: 'score' } }),
    });

  const instA = makeInstance('inst-a', clusterA);
  const instB = makeInstance('inst-b', clusterB);

  await instA.clusterReady;
  await instB.clusterReady;
  await Promise.all([
    new Promise<void>((r) => instA.server.listen(0, r)),
    new Promise<void>((r) => instB.server.listen(0, r)),
  ]);

  const portA = (instA.server.address() as AddressInfo).port;
  const portB = (instB.server.address() as AddressInfo).port;
  const baseA = `http://127.0.0.1:${portA}`;
  const baseB = `http://127.0.0.1:${portB}`;

  const clientA = await openWsCollector(`ws://127.0.0.1:${portA}/ws?matchId=demo&since=0`);
  const clientB = await openWsCollector(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=0`);

  try {
    // Start both simulators at the same time — only ONE may become leader.
    instA.startSimulator();
    instB.startSimulator();

    // Wait for at least 4 balls to be simulated.
    const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 3000) => {
      const start = Date.now();
      while (!predicate()) {
        if (Date.now() - start > timeoutMs) {
          throw new Error(`Timed out waiting for ${label}`);
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    await waitFor(() => clientA.balls.length >= 4 && clientB.balls.length >= 4, 'initial 4 balls');

    const activeLeaders = [instA.isLeader(), instB.isLeader()].filter(Boolean).length;
    assert.equal(activeLeaders, 1, 'exactly one instance must hold the simulator leader lease');

    const firstLeader = instA.isLeader() ? instA : instB;
    const standby = firstLeader === instA ? instB : instA;
    const seqBeforeStop = db.balls[db.balls.length - 1].seq;

    // Stop the leader — standby must safely take over and continue seq without gaps/dupes.
    firstLeader.stopSimulator();

    await waitFor(() => standby.isLeader(), 'standby takeover', 1500);
    await waitFor(
      () =>
        clientA.balls.some((b) => b.seq >= Math.max(10, seqBeforeStop + 3)) &&
        clientB.balls.some((b) => b.seq >= Math.max(10, seqBeforeStop + 3)),
      'post-takeover balls & innings end',
    );

    // Send a chat message through Instance A and confirm Instance B's fan receives it once.
    const fanToken = signToken(
      { id: 42, email: 'fan@example.com', role: 'fan' },
      TEST_SECRET,
      '1h',
    );
    const chatRes = await fetch(`${baseA}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${fanToken}`,
      },
      body: JSON.stringify({ text: 'Great bowling from both ends!' }),
    });
    assert.equal(chatRes.status, 201);

    await waitFor(
      () =>
        clientA.chats.length === 1 &&
        clientB.chats.length === 1 &&
        clientA.summaries.length >= 1 &&
        clientB.summaries.length >= 1,
      'chat and summary fan-out to both instances',
    );

    // Stop remaining simulator and let trailing commentary settle.
    standby.stopSimulator();
    const totalBalls = db.balls.length;
    await waitFor(
      () => clientA.commentary.length === totalBalls && clientB.commentary.length === totalBalls,
      'all commentary on both instances',
    );

    // Assert zero duplicates and zero gaps across BOTH instances.
    assertStrictlySequential(clientA.balls.map((b) => b.seq), 'clientA balls');
    assertStrictlySequential(clientB.balls.map((b) => b.seq), 'clientB balls');
    assert.equal(clientA.balls.length, totalBalls);
    assert.equal(clientB.balls.length, totalBalls);
    assert.equal(clientA.chats.length, 1);
    assert.equal(clientB.chats.length, 1);
    assert.equal(clientA.chats[0].text, 'Great bowling from both ends!');
    assert.equal(clientB.chats[0].text, 'Great bowling from both ends!');
    assert.equal(new Set(clientA.commentary.map((c) => c.seq)).size, totalBalls);
    assert.equal(new Set(clientB.commentary.map((c) => c.seq)).size, totalBalls);
    assert.equal(clientA.summaries.length, clientB.summaries.length);
    assert.equal(
      new Set(clientA.summaries.map((s) => `${s.cycle}:${s.innings}`)).size,
      clientA.summaries.length,
    );
    assert.equal(
      new Set(clientB.summaries.map((s) => `${s.cycle}:${s.innings}`)).size,
      clientB.summaries.length,
    );

    // Keep baseB referenced cleanly.
    const healthB = await fetch(`${baseB}/api/health`);
    assert.equal(healthB.status, 200);
  } finally {
    clientA.ws.close();
    clientB.ws.close();
    instA.stopSimulator();
    instB.stopSimulator();
    instA.stopCluster();
    instB.stopCluster();
    await Promise.all([
      new Promise<void>((r) => instA.server.close(() => r())),
      new Promise<void>((r) => instB.server.close(() => r())),
      clusterA.close(),
      clusterB.close(),
    ]);
    instA.wss.close();
    instB.wss.close();
  }
});

test('chat and ask rate limits are shared across two instances', async () => {
  const db = new SharedClusterPool();
  const hub = createInMemoryClusterHub({ leaseTtlMs: 200, leaseRenewIntervalMs: 50 });
  const clusterA = hub.createAdapter('rl-a');
  const clusterB = hub.createAdapter('rl-b');

  const makeInstance = (id: string, cluster: typeof clusterA) =>
    createApp({
      db,
      jwtSecret: TEST_SECRET,
      cluster,
      instanceId: id,
      chatRateLimitMax: 5,
      chatRateLimitWindowMs: 10_000,
      askRateLimitMax: 2,
      askRateLimitWindowMs: 60_000,
      chatModerator: async () => ({ status: 'allow' }),
      commentaryGenerator: async (_m, ball) => ({ line: `${ball.seq}`, source: 'template' }),
      summaryGenerator: async () => ({ summary: 'Done', highlights: ['a', 'b', 'c'], source: 'template' }),
      askClassifier: async () => ({ status: 'ok', intent: { type: 'score' } }),
    });

  const instA = makeInstance('rl-a', clusterA);
  const instB = makeInstance('rl-b', clusterB);
  await instA.clusterReady;
  await instB.clusterReady;
  await Promise.all([
    new Promise<void>((r) => instA.server.listen(0, r)),
    new Promise<void>((r) => instB.server.listen(0, r)),
  ]);

  const baseA = `http://127.0.0.1:${(instA.server.address() as AddressInfo).port}`;
  const baseB = `http://127.0.0.1:${(instB.server.address() as AddressInfo).port}`;
  const token = signToken(
    { id: 7, email: 'rl@example.com', role: 'fan' },
    TEST_SECRET,
    '1h',
  );

  try {
    // 3 chat messages on A + 2 on B = 5 allowed total.
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${baseA}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: `msg A ${i}` }),
      });
      assert.equal(res.status, 201);
    }
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${baseB}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: `msg B ${i}` }),
      });
      assert.equal(res.status, 201);
    }
    // 6th on A must be rejected with 429 because the limit is shared.
    const blockedChat = await fetch(`${baseA}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: 'msg 6 should block' }),
    });
    assert.equal(blockedChat.status, 429);

    // 1 ask on A + 1 ask on B = 2 allowed total.
    const ask1 = await fetch(`${baseA}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: 'What is the score?' }),
    });
    assert.equal(ask1.status, 200);

    const ask2 = await fetch(`${baseB}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: 'What is the score?' }),
    });
    assert.equal(ask2.status, 200);

    // 3rd ask on A must return 429.
    const ask3 = await fetch(`${baseA}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: 'What is the score?' }),
    });
    assert.equal(ask3.status, 429);
  } finally {
    instA.stopCluster();
    instB.stopCluster();
    await Promise.all([
      new Promise<void>((r) => instA.server.close(() => r())),
      new Promise<void>((r) => instB.server.close(() => r())),
      clusterA.close(),
      clusterB.close(),
    ]);
    instA.wss.close();
    instB.wss.close();
  }
});

test('standby takes over after abrupt leader lease expiry without release', async () => {
  let clock = 1000;
  const timedHub = createInMemoryClusterHub({
    leaseTtlMs: 120,
    leaseRenewIntervalMs: 30,
    now: () => clock,
  });

  const a = timedHub.createAdapter('crash-a');
  const b = timedHub.createAdapter('crash-b');

  // A acquires lease.
  assert.equal(await a.tryAcquireOrRenewLease('demo', 'crash-a', 120), true);
  // While lease is active, B cannot steal it.
  clock += 50;
  assert.equal(await b.tryAcquireOrRenewLease('demo', 'crash-b', 120), false);
  // A renews once before crashing.
  assert.equal(await a.tryAcquireOrRenewLease('demo', 'crash-a', 120), true);
  // A crashes abruptly without calling releaseLease(). B still blocked before TTL.
  clock += 100;
  assert.equal(await b.tryAcquireOrRenewLease('demo', 'crash-b', 120), false);
  // Once TTL passes (120ms since A's last renewal), B safely takes over.
  clock += 25;
  assert.equal(await b.tryAcquireOrRenewLease('demo', 'crash-b', 120), true);
  // Stale A cannot renew or steal it back while B holds it.
  assert.equal(await a.tryAcquireOrRenewLease('demo', 'crash-a', 120), false);
  // Stale A calling releaseLease must not release B's lease.
  await a.releaseLease('demo', 'crash-a');
  assert.equal(await a.tryAcquireOrRenewLease('demo', 'crash-a', 120), false);
});
