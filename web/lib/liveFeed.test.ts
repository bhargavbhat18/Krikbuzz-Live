import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getAnnouncementForBall,
  getBallChip,
  getCurrentOverBalls,
  getReconnectDelayMs,
  LiveMatchConnection,
  mergeBalls,
  type LiveFeedSnapshot,
  type SocketLike,
  type TimerHandle,
} from './liveFeed.ts';
import type { Ball } from './types.ts';

function makeBall(seq: number, overrides: Partial<Ball> = {}): Ball {
  return {
    type: 'ball',
    seq,
    cycle: 1,
    innings: 1,
    legalBalls: seq,
    runs: seq,
    wickets: 0,
    target: null,
    extra: null,
    wicket: false,
    over: Math.floor((seq - 1) / 6),
    ball: ((seq - 1) % 6) + 1,
    runRate: 6,
    battingTeam: 'Mumbai Comets',
    bowlingTeam: 'Bengaluru Pulse',
    striker: 'Rohan Verma',
    nonStriker: 'Karan Mehta',
    bowler: 'Neeraj Shetty',
    runsOffBat: 1,
    extraRuns: 0,
    extraType: null,
    dismissalType: null,
    playerOut: null,
    ...overrides,
  };
}

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(public readonly url: string) {}

  open() {
    this.onopen?.();
  }

  receive(ball: Ball) {
    this.onmessage?.({ data: JSON.stringify(ball) });
  }

  disconnect() {
    this.onclose?.();
  }

  close() {
    this.closed = true;
  }
}

class FakeScheduler {
  private nextId = 1;
  pending = new Map<number, { fn: () => void; ms: number }>();

  setTimer = (fn: () => void, ms: number): TimerHandle => {
    const id = this.nextId++;
    this.pending.set(id, { fn, ms });
    return id as unknown as TimerHandle;
  };

  clearTimer = (handle: TimerHandle) => {
    this.pending.delete(handle as unknown as number);
  };

  delays(): number[] {
    return [...this.pending.values()].map((t) => t.ms);
  }

  runNext(): number | null {
    const first = this.pending.entries().next();
    if (first.done) return null;
    const [id, task] = first.value;
    this.pending.delete(id);
    task.fn();
    return task.ms;
  }

  runAll() {
    while (this.pending.size > 0) {
      this.runNext();
    }
  }
}

test('getReconnectDelayMs increases exponentially, caps at max, and adds jitter', () => {
  assert.equal(getReconnectDelayMs(0, () => 0, 1000, 10000, 500), 1000);
  assert.equal(getReconnectDelayMs(1, () => 0, 1000, 10000, 500), 2000);
  assert.equal(getReconnectDelayMs(2, () => 0.5, 1000, 10000, 500), 4250);
  assert.equal(getReconnectDelayMs(3, () => 1, 1000, 10000, 500), 8500);
  // Capped at maxMs + jitter
  assert.equal(getReconnectDelayMs(10, () => 0.4, 1000, 10000, 500), 10200);
});

test('mergeBalls ignores duplicates and sorts ascending', () => {
  const existing = [makeBall(1), makeBall(2)];
  const incoming = [makeBall(2), makeBall(4), makeBall(3), makeBall(1)];
  const merged = mergeBalls(existing, incoming);

  assert.deepEqual(
    merged.balls.map((b) => b.seq),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    merged.added.map((b) => b.seq),
    [4, 3],
  );
  assert.equal(merged.lastSeq, 4);

  const dupOnly = mergeBalls(merged.balls, [makeBall(3), makeBall(4)]);
  assert.equal(dupOnly.added.length, 0);
  assert.equal(dupOnly.lastSeq, 4);
});

test('getAnnouncementForBall announces only wickets and boundaries (4s and 6s)', () => {
  assert.equal(getAnnouncementForBall(makeBall(1, { runsOffBat: 0 })), null);
  assert.equal(getAnnouncementForBall(makeBall(2, { runsOffBat: 1 })), null);
  assert.equal(getAnnouncementForBall(makeBall(3, { runsOffBat: 2 })), null);
  assert.equal(getAnnouncementForBall(makeBall(4, { runsOffBat: 3 })), null);
  assert.equal(
    getAnnouncementForBall(
      makeBall(5, { runsOffBat: 0, extraRuns: 1, extraType: 'wide', extra: 'wide' }),
    ),
    null,
  );
  assert.equal(
    getAnnouncementForBall(
      makeBall(6, { runsOffBat: 0, extraRuns: 1, extraType: 'noball', extra: 'noball' }),
    ),
    null,
  );

  const fourMsg = getAnnouncementForBall(makeBall(7, { runsOffBat: 4, runs: 10, wickets: 1 }));
  assert.match(fourMsg ?? '', /Four!/i);

  const sixMsg = getAnnouncementForBall(makeBall(8, { runsOffBat: 6, runs: 16, wickets: 1 }));
  assert.match(sixMsg ?? '', /Six!/i);

  const wicketMsg = getAnnouncementForBall(
    makeBall(9, { wicket: true, dismissalType: 'caught', playerOut: 'Rohan Verma', runsOffBat: 0 }),
  );
  assert.match(wicketMsg ?? '', /Wicket!/i);
  assert.match(wicketMsg ?? '', /caught/i);
});

test('getBallChip and getCurrentOverBalls format deliveries clearly', () => {
  assert.equal(getBallChip(makeBall(1, { runsOffBat: 0 })).label, '•');
  assert.equal(getBallChip(makeBall(2, { runsOffBat: 4 })).tone, 'four');
  assert.equal(getBallChip(makeBall(3, { runsOffBat: 6 })).tone, 'six');
  assert.equal(getBallChip(makeBall(4, { wicket: true })).label, 'W');
  assert.equal(getBallChip(makeBall(5, { extra: 'wide', extraType: 'wide', extraRuns: 1 })).label, 'Wd');

  const balls = [makeBall(5), makeBall(6), makeBall(7), makeBall(8)];
  assert.deepEqual(
    getCurrentOverBalls(balls).map((b) => b.seq),
    [7, 8],
  );
});

test('LiveMatchConnection loads history first, connects with since=<lastSeq>, reconnects with backoff+jitter, ignores duplicates, and counts missed balls', async () => {
  const order: string[] = [];
  const sockets: FakeSocket[] = [];
  const scheduler = new FakeScheduler();
  const announcements: string[] = [];
  const newBallBatches: number[][] = [];
  const states: LiveFeedSnapshot[] = [];

  const conn = new LiveMatchConnection({
    apiUrl: 'http://api.test',
    wsUrl: 'ws://api.test/ws',
    matchId: 'demo',
    fetchImpl: (async (url) => {
      order.push(`fetch:${String(url)}`);
      // History includes a boundary — must NOT announce on initial load!
      return new Response(
        JSON.stringify({ balls: [makeBall(1), makeBall(2, { runsOffBat: 4 })] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch,
    WebSocketImpl: class extends FakeSocket {
      constructor(url: string) {
        super(url);
        order.push(`ws:${url}`);
        sockets.push(this);
      }
    },
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
    random: () => 0.5,
    baseDelayMs: 1000,
    maxDelayMs: 10000,
    jitterMs: 400,
    catchupWindowMs: 500,
    isOnline: () => true,
    onState: (s) => states.push(s),
    onAnnouncement: (msg) => announcements.push(msg),
    onNewBalls: (added) => newBallBatches.push(added.map((b) => b.seq)),
  });

  await conn.start();

  // Loaded existing balls FIRST, then opened WebSocket with since=2.
  assert.deepEqual(order, [
    'fetch:http://api.test/api/matches/demo/balls?since=0',
    'ws:ws://api.test/ws?matchId=demo&since=2',
  ]);
  assert.equal(announcements.length, 0);

  // First open -> Live.
  sockets[0].open();
  assert.equal(states.at(-1)?.connectionStatus, 'live');

  // Receive ball 3 (live) and duplicate ball 2 (must be ignored).
  sockets[0].receive(makeBall(2, { runsOffBat: 4 }));
  sockets[0].receive(makeBall(3, { runsOffBat: 6 }));
  assert.equal(states.at(-1)?.lastSeq, 3);
  assert.equal(announcements.length, 1);
  assert.match(announcements[0], /Six!/i);

  // First disconnect -> schedules reconnect at 1000 + 0.5 * 400 = 1200ms.
  sockets[0].disconnect();
  assert.equal(states.at(-1)?.connectionStatus, 'reconnecting');
  assert.equal(states.at(-1)?.nextRetryMs, 1200);

  // Retry fails again before opening -> next backoff is 2000 + 200 = 2200ms.
  scheduler.runNext();
  assert.equal(sockets[1].url, 'ws://api.test/ws?matchId=demo&since=3');
  sockets[1].disconnect();
  assert.equal(states.at(-1)?.nextRetryMs, 2200);

  // Third socket connects and replays duplicate #3 + 2 missed balls (#4, #5).
  scheduler.runNext();
  assert.equal(sockets[2].url, 'ws://api.test/ws?matchId=demo&since=3');
  sockets[2].open();
  assert.equal(states.at(-1)?.connectionStatus, 'live');

  sockets[2].receive(makeBall(3)); // duplicate: ignored
  sockets[2].receive(makeBall(4)); // missed #1
  sockets[2].receive(makeBall(5, { wicket: true, dismissalType: 'bowled' })); // missed #2

  // Flush catchup timer.
  scheduler.runAll();

  const finalState = states.at(-1)!;
  assert.deepEqual(
    finalState.balls.map((b) => b.seq),
    [1, 2, 3, 4, 5],
  );
  assert.equal(finalState.missedBallsCount, 2);
  assert.equal(announcements.length, 2);
  assert.match(announcements[1], /Wicket!/i);
  assert.deepEqual(newBallBatches, [[3], [4], [5]]);

  conn.dispose();
});

test('LiveMatchConnection handles initial fetch error, retry, and offline/online transitions', async () => {
  const scheduler = new FakeScheduler();
  const sockets: FakeSocket[] = [];
  const states: LiveFeedSnapshot[] = [];
  let online = true;
  let networkHandlers: { online: () => void; offline: () => void } | null = null;
  let fetchCount = 0;

  const conn = new LiveMatchConnection({
    apiUrl: 'http://api.test',
    wsUrl: 'ws://api.test/ws',
    matchId: 'demo',
    fetchImpl: (async () => {
      fetchCount += 1;
      if (fetchCount === 1) {
        throw new Error('Network down');
      }
      return new Response(JSON.stringify({ balls: [makeBall(1)] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
    WebSocketImpl: class extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    },
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
    random: () => 0,
    isOnline: () => online,
    onNetworkEvents: (handlers) => {
      networkHandlers = handlers;
      return () => {
        networkHandlers = null;
      };
    },
    onState: (s) => states.push(s),
  });

  await conn.start();
  assert.equal(states.at(-1)?.phase, 'error');
  assert.equal(states.at(-1)?.connectionStatus, 'offline');
  assert.match(states.at(-1)?.error ?? '', /Network down/);

  // Manual retry reloads balls and connects WS.
  conn.retry();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(states.at(-1)?.phase, 'ready');
  sockets[0].open();
  assert.equal(states.at(-1)?.connectionStatus, 'live');

  // Browser goes offline -> immediate offline state, no reconnect timer.
  online = false;
  networkHandlers!.offline();
  assert.equal(states.at(-1)?.connectionStatus, 'offline');
  assert.equal(scheduler.pending.size, 0);

  // Browser comes back online -> reconnects with since=1.
  online = true;
  networkHandlers!.online();
  assert.equal(sockets[1].url, 'ws://api.test/ws?matchId=demo&since=1');
  sockets[1].open();
  assert.equal(states.at(-1)?.connectionStatus, 'live');

  conn.dispose();
  assert.equal(networkHandlers, null);
});

test('LiveMatchConnection routes type:chat messages separately without touching ball seq', async () => {
  const sockets: FakeSocket[] = [];
  const scheduler = new FakeScheduler();
  const chatSeen: string[] = [];
  let openCount = 0;
  let lastState: LiveFeedSnapshot | null = null;

  const conn = new LiveMatchConnection({
    apiUrl: 'http://api.test',
    wsUrl: 'ws://api.test/ws',
    matchId: 'demo',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ balls: [makeBall(1)] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
    WebSocketImpl: class extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    },
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
    isOnline: () => true,
    onState: (s) => {
      lastState = s;
    },
    onChatMessage: (msg) => chatSeen.push(msg.text),
    onSocketOpen: () => {
      openCount += 1;
    },
  });

  await conn.start();
  sockets[0].open();
  sockets[0].onmessage?.({
    data: JSON.stringify({
      type: 'chat',
      id: 7,
      matchId: 'demo',
      user: 'Alice',
      text: '<script>alert(1)</script>',
      createdAt: '2026-12-22T08:00:00.000Z',
    }),
  });

  assert.equal(openCount, 1);
  assert.deepEqual(chatSeen, ['<script>alert(1)</script>']);
  assert.equal(lastState!.lastSeq, 1);
  assert.equal(lastState!.balls.length, 1);

  conn.dispose();
});

test('LiveMatchConnection routes type:commentary messages separately without touching ball seq', async () => {
  const sockets: FakeSocket[] = [];
  const scheduler = new FakeScheduler();
  const lines: string[] = [];
  let lastState: LiveFeedSnapshot | null = null;

  const conn = new LiveMatchConnection({
    apiUrl: 'http://api.test',
    wsUrl: 'ws://api.test/ws',
    matchId: 'demo',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ balls: [makeBall(1)] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
    WebSocketImpl: class extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    },
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
    isOnline: () => true,
    onState: (s) => {
      lastState = s;
    },
    onCommentary: (msg) => lines.push(`${msg.seq}:${msg.line}`),
  });

  await conn.start();
  sockets[0].open();
  sockets[0].onmessage?.({
    data: JSON.stringify({
      type: 'commentary',
      matchId: 'demo',
      seq: 1,
      line: 'Crisp single!',
      source: 'template',
    }),
  });

  assert.deepEqual(lines, ['1:Crisp single!']);
  assert.equal(lastState!.lastSeq, 1);
  assert.equal(lastState!.balls.length, 1);

  conn.dispose();
});

test('LiveMatchConnection routes type:summary messages separately without touching ball seq', async () => {
  const sockets: FakeSocket[] = [];
  const scheduler = new FakeScheduler();
  const summariesSeen: string[] = [];
  let lastState: LiveFeedSnapshot | null = null;

  const conn = new LiveMatchConnection({
    apiUrl: 'http://api.test',
    wsUrl: 'ws://api.test/ws',
    matchId: 'demo',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ balls: [makeBall(1)] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
    WebSocketImpl: class extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    },
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
    isOnline: () => true,
    onState: (s) => {
      lastState = s;
    },
    onSummary: (msg) => summariesSeen.push(`${msg.cycle}:${msg.innings}:${msg.highlights.length}`),
  });

  await conn.start();
  sockets[0].open();
  sockets[0].onmessage?.({
    data: JSON.stringify({
      type: 'summary',
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      battingTeam: 'Mumbai Comets',
      bowlingTeam: 'Bengaluru Pulse',
      summary: 'Mumbai Comets posted 150/6 in 20.0 overs.',
      highlights: ['Top scorer', 'Best bowler', 'Biggest over'],
      source: 'template',
      createdAt: '2026-12-23T06:00:00.000Z',
    }),
  });

  assert.deepEqual(summariesSeen, ['1:1:3']);
  assert.equal(lastState!.lastSeq, 1);
  assert.equal(lastState!.balls.length, 1);

  conn.dispose();
});
