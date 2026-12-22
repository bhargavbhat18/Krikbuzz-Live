import WebSocket from 'ws';

const argUrl = process.argv[2];
const durationMs = Number(process.argv[3] ?? 10000);
const CLIENT_COUNT = 50;

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function isOrderedNoGaps(seqs) {
  return seqs.length > 0 && seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1);
}

async function resolveStartUrl() {
  if (argUrl) {
    const parsed = new URL(argUrl);
    return {
      wsUrl: argUrl,
      matchId: parsed.searchParams.get('matchId') ?? 'demo',
      baseWs: `${parsed.protocol}//${parsed.host}${parsed.pathname}`,
      since: Number(parsed.searchParams.get('since') ?? 0) || 0,
    };
  }
  const baseWs = 'ws://localhost:4000/ws';
  const matchId = 'demo';
  let since = 0;
  try {
    const res = await fetch(`http://localhost:4000/api/matches/${matchId}/balls?since=0`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.balls) && data.balls.length > 0) {
        since = data.balls[data.balls.length - 1].seq;
      }
    }
  } catch {
    // Fall back to since=0 if HTTP pre-check fails.
  }
  return {
    wsUrl: `${baseWs}?matchId=${encodeURIComponent(matchId)}&since=${since}`,
    matchId,
    baseWs,
    since,
  };
}

async function runReconnectTest({ baseWs, matchId, since }) {
  const monitorSeqs = [];
  const monitor = new WebSocket(`${baseWs}?matchId=${encodeURIComponent(matchId)}&since=${since}`);
  monitor.on('message', (m) => {
    const msg = JSON.parse(m.toString());
    if (msg.type !== 'ball') return;
    monitorSeqs.push(msg.seq);
  });

  const firstSeq = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${baseWs}?matchId=${encodeURIComponent(matchId)}&since=${since}`);
    let got = null;
    ws.on('message', (m) => {
      if (got !== null) return;
      const msg = JSON.parse(m.toString());
      if (msg.type !== 'ball') return;
      got = msg.seq;
      ws.once('close', () => resolve(got));
      ws.close();
    });
    ws.on('error', reject);
  });

  // Wait until at least 2 more balls arrive while disconnected.
  const targetSeq = firstSeq + 2;
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (monitorSeqs.some((s) => s >= targetSeq)) {
        clearInterval(timer);
        resolve();
      }
    }, 100);
  });

  const expectedLast = Math.max(...monitorSeqs);
  const expected = Array.from({ length: expectedLast - firstSeq }, (_, i) => firstSeq + 1 + i);

  const replayStart = performance.now();
  const replayed = await new Promise((resolve, reject) => {
    const seen = [];
    const ws = new WebSocket(`${baseWs}?matchId=${encodeURIComponent(matchId)}&since=${firstSeq}`);
    ws.on('open', () => {
      // Measure from socket open to final missed ball received.
    });
    ws.on('message', (m) => {
      const msg = JSON.parse(m.toString());
      if (msg.type !== 'ball') return;
      const seq = msg.seq;
      seen.push(seq);
      if (seq >= expectedLast) {
        ws.close();
        resolve({ seen, elapsedMs: performance.now() - replayStart });
      }
    });
    ws.on('error', reject);
  });

  monitor.close();

  const exact =
    replayed.seen.length === expected.length &&
    replayed.seen.every((s, i) => s === expected[i]);

  return {
    passed: exact,
    disconnectedAt: firstSeq,
    expectedLast,
    receivedCount: replayed.seen.length,
    replayMs: Number(replayed.elapsedMs.toFixed(2)),
  };
}

const config = await resolveStartUrl();
console.log(`Connecting ${CLIENT_COUNT} clients to ${config.wsUrl} for ${durationMs}ms...`);

const arrivalBySeq = new Map();
const clients = Array.from({ length: CLIENT_COUNT }, () => {
  const seen = [];
  const ws = new WebSocket(config.wsUrl);
  ws.on('message', (m) => {
    const at = performance.now();
    const msg = JSON.parse(m.toString());
    if (msg.type !== 'ball') return;
    const seq = msg.seq;
    seen.push(seq);
    const list = arrivalBySeq.get(seq) ?? [];
    list.push(at);
    arrivalBySeq.set(seq, list);
  });
  ws.on('error', (e) => console.error(e.message));
  return { ws, seen };
});

const reconnectPromise = runReconnectTest(config).catch((err) => ({
  passed: false,
  error: err instanceof Error ? err.message : String(err),
}));

await new Promise((resolve) => setTimeout(resolve, durationMs));

const okCount = clients.filter((c) => isOrderedNoGaps(c.seen)).length;
clients.forEach((c) => c.ws.close());

// Fan-out delivery spread: time from first client receiving a ball to every client receiving it.
const spreads = [];
let fullBroadcasts = 0;
for (const times of arrivalBySeq.values()) {
  if (times.length === CLIENT_COUNT) {
    fullBroadcasts += 1;
    const first = Math.min(...times);
    for (const t of times) spreads.push(t - first);
  }
}

console.log(`${okCount}/${CLIENT_COUNT} clients received balls in order with no gaps`);
if (fullBroadcasts > 0) {
  console.log(
    `Fan-out delivery time across ${fullBroadcasts} ball(s) (${CLIENT_COUNT} clients each): ` +
      `min=${Math.min(...spreads).toFixed(2)}ms ` +
      `p50=${percentile(spreads, 50).toFixed(2)}ms ` +
      `p95=${percentile(spreads, 95).toFixed(2)}ms ` +
      `max=${Math.max(...spreads).toFixed(2)}ms`,
  );
} else {
  console.log('Fan-out delivery time: no ball was received by all 50 clients in the window');
}

const reconnect = await reconnectPromise;
if (reconnect.passed) {
  console.log(
    `Reconnect replay PASS: missed ${reconnect.receivedCount} ball(s) ` +
      `(${reconnect.disconnectedAt + 1}..${reconnect.expectedLast}) in ${reconnect.replayMs}ms`,
  );
} else {
  console.log('Reconnect replay FAIL:', reconnect);
}

if (okCount !== CLIENT_COUNT || !reconnect.passed) {
  process.exitCode = 1;
}
