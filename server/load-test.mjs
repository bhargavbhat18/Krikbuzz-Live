import WebSocket from 'ws';

const rawArgUrl = process.argv[2] ?? 'ws://localhost:4000/ws?matchId=demo&since=0';
const CLIENT_COUNT = Number(process.argv[3] ?? 50);
const RECONNECT_COUNT = Math.min(10, Math.max(1, Math.floor(CLIENT_COUNT * 0.2)));
const WARM_LIVE_MS = 9000;
const DISCONNECT_MS = 10000;
const POST_RECONNECT_MS = 5000;
const TARGET_MS = 1000;

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function parseTarget(input) {
  const parsed = new URL(input);
  const matchId = parsed.searchParams.get('matchId') ?? 'demo';
  const hasExplicitSince = parsed.searchParams.has('since');
  const explicitSince = hasExplicitSince ? Number(parsed.searchParams.get('since')) || 0 : null;
  const httpProto = parsed.protocol === 'wss:' ? 'https:' : 'http:';
  const httpBase = `${httpProto}//${parsed.host}`;
  const baseWs = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  return { baseWs, httpBase, matchId, explicitSince };
}

async function sampleClockOffset(httpBase, samples = 5) {
  let best = null;
  for (let i = 0; i < samples; i += 1) {
    const t0 = Date.now();
    const p0 = performance.now();
    try {
      const res = await fetch(`${httpBase}/api/health`);
      const p1 = performance.now();
      const t1 = Date.now();
      const rttMs = p1 - p0;
      const dateHeader = res.headers.get('date');
      const serverDateMs = dateHeader ? Date.parse(dateHeader) : NaN;
      if (Number.isFinite(serverDateMs)) {
        const midpoint = (t0 + t1) / 2;
        const offsetMs = serverDateMs - midpoint;
        if (!best || rttMs < best.rttMs) {
          best = { rttMs, offsetMs, serverDateMs };
        }
      } else if (!best || rttMs < best.rttMs) {
        best = { rttMs, offsetMs: null, serverDateMs: null };
      }
    } catch {
      // Ignore single probe failure.
    }
  }
  return best;
}

async function fetchLatestSeq(httpBase, matchId) {
  const res = await fetch(`${httpBase}/api/matches/${encodeURIComponent(matchId)}/balls?since=0`);
  if (!res.ok) throw new Error(`GET balls failed with HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data.balls) || data.balls.length === 0) return 0;
  return data.balls[data.balls.length - 1].seq;
}

function analyzeSequence(seqs, expectedSeqs) {
  const seen = new Set();
  const repeated = [];
  let outOfOrder = 0;
  for (let i = 0; i < seqs.length; i += 1) {
    const s = seqs[i];
    if (seen.has(s)) repeated.push(s);
    seen.add(s);
    if (i > 0 && s < seqs[i - 1]) outOfOrder += 1;
  }
  const missed = expectedSeqs.filter((s) => !seen.has(s));
  return { missed, repeated, outOfOrder };
}

function attachSocket(client, wsUrl, state) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    client.ws = ws;
    const timeout = setTimeout(() => {
      reject(new Error(`Client ${client.id} timed out connecting`));
    }, 30000);

    ws.once('open', () => {
      clearTimeout(timeout);
      resolve(ws);
    });

    ws.on('message', (raw) => {
      const recvPerf = performance.now();
      const recvEpoch = Date.now();
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type !== 'ball' || typeof msg.seq !== 'number') return;
      if (msg.seq <= state.startSeq) return; // Ignore replayed history.

      client.seqs.push(msg.seq);
      if (client.reconnectingPhase) {
        client.replayedSeqs.push(msg.seq);
      }
      if (msg.seq > client.lastSeq) client.lastSeq = msg.seq;

      // Record live arrivals (only when this client did not miss the ball during its disconnect).
      const createdRaw = msg.createdAt ?? msg.timestamp ?? msg.serverTime ?? null;
      if (!client.reconnectingPhase) {
        const list = state.arrivalsBySeq.get(msg.seq) ?? [];
        list.push({
          clientId: client.id,
          recvPerf,
          recvEpoch,
          createdMs:
            typeof createdRaw === 'number'
              ? createdRaw
              : typeof createdRaw === 'string' && Number.isFinite(Date.parse(createdRaw))
                ? Date.parse(createdRaw)
                : null,
        });
        state.arrivalsBySeq.set(msg.seq, list);
      }
      if (msg.seq > state.highestSeq) state.highestSeq = msg.seq;
    });

    ws.on('error', (err) => {
      clearTimeout(timeout);
      client.errors.push(err.message);
      reject(err);
    });
  });
}

const target = parseTarget(rawArgUrl);
console.log(`Target: ${target.baseWs} (matchId=${target.matchId}, clients=${CLIENT_COUNT})`);

const clock = await sampleClockOffset(target.httpBase, 5);
if (clock) {
  console.log(
    `HTTP /api/health probe: minRTT=${clock.rttMs.toFixed(1)}ms` +
      ` (est. one-way ~${(clock.rttMs / 2).toFixed(1)}ms),` +
      ` clockOffset=${clock.offsetMs === null ? 'unavailable' : `${clock.offsetMs.toFixed(0)}ms (±500ms HTTP Date resolution)`}`,
  );
} else {
  console.log('HTTP /api/health probe: unavailable');
}

const startSeq =
  target.explicitSince !== null
    ? target.explicitSince
    : await fetchLatestSeq(target.httpBase, target.matchId);
console.log(`Starting live measurement strictly after seq=${startSeq} (history excluded).`);

const state = {
  startSeq,
  highestSeq: startSeq,
  arrivalsBySeq: new Map(),
};

const clients = Array.from({ length: CLIENT_COUNT }, (_, id) => ({
  id,
  ws: null,
  seqs: [],
  replayedSeqs: [],
  lastSeq: startSeq,
  disconnectedAt: null,
  reconnectingPhase: false,
  errors: [],
}));

const initialUrl = `${target.baseWs}?matchId=${encodeURIComponent(target.matchId)}&since=${startSeq}`;
await Promise.all(clients.map((c) => attachSocket(c, initialUrl, state)));
console.log(`All ${CLIENT_COUNT}/${CLIENT_COUNT} WebSocket clients connected.`);

// Phase 1: wait for several live balls with all 50 clients connected.
await new Promise((r) => setTimeout(r, WARM_LIVE_MS));

// Track expected live balls from continuous clients (indices RECONNECT_COUNT..CLIENT_COUNT-1).
const toReconnect = clients.slice(0, RECONNECT_COUNT);
const continuous = clients.slice(RECONNECT_COUNT);

// Phase 2: disconnect RECONNECT_COUNT clients cleanly and wait 10 seconds.
await Promise.all(
  toReconnect.map(
    (c) =>
      new Promise((resolve) => {
        c.disconnectedAt = c.lastSeq;
        c.reconnectingPhase = true;
        if (!c.ws || c.ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        c.ws.once('close', resolve);
        c.ws.close();
      }),
  ),
);
console.log(
  `Disconnected ${toReconnect.length} clients for ${DISCONNECT_MS / 1000}s ` +
    `(lastSeq range: ${Math.min(...toReconnect.map((c) => c.disconnectedAt))}..${Math.max(...toReconnect.map((c) => c.disconnectedAt))}).`,
);
await new Promise((r) => setTimeout(r, DISCONNECT_MS));

// Phase 3: reconnect disconnected clients with their last seq.
const reconnectStart = performance.now();
await Promise.all(
  toReconnect.map((c) => {
    const url = `${target.baseWs}?matchId=${encodeURIComponent(target.matchId)}&since=${c.disconnectedAt}`;
    return attachSocket(c, url, state);
  }),
);
const reconnectHandshakeMs = performance.now() - reconnectStart;
console.log(
  `Reconnected ${toReconnect.length} clients in ${reconnectHandshakeMs.toFixed(1)}ms; waiting ${POST_RECONNECT_MS / 1000}s for replay + live balls...`,
);
await new Promise((r) => setTimeout(r, POST_RECONNECT_MS));

// Freeze sequence snapshot and close all clients cleanly.
const finalSeq = state.highestSeq;
const expectedAll =
  finalSeq > startSeq
    ? Array.from({ length: finalSeq - startSeq }, (_, i) => startSeq + 1 + i)
    : [];

for (const c of clients) {
  try {
    c.ws?.close();
  } catch {
    // Ignore close errors.
  }
}

// Compute per-ball first-to-last client fan-out spread for balls seen by all connected clients
// (during Phase 1 all 50 were connected; during Phase 2/3 the 40 continuous clients received live balls).
const spreadsAll50 = [];
const spreads40 = [];
const serverDelays = [];
let hasServerTimestamp = false;
const continuousIds = new Set(continuous.map((c) => c.id));

for (const [seq, arrivals] of [...state.arrivalsBySeq.entries()].sort((a, b) => a[0] - b[0])) {
  const uniqueAll = new Map();
  const uniqueCont = new Map();
  for (const a of arrivals) {
    if (!uniqueAll.has(a.clientId)) uniqueAll.set(a.clientId, a);
    if (continuousIds.has(a.clientId) && !uniqueCont.has(a.clientId)) uniqueCont.set(a.clientId, a);
    if (a.createdMs !== null) {
      hasServerTimestamp = true;
      const offset = clock?.offsetMs ?? 0;
      serverDelays.push(a.recvEpoch + offset - a.createdMs);
    }
  }

  if (uniqueAll.size === CLIENT_COUNT) {
    const times = [...uniqueAll.values()].map((a) => a.recvPerf);
    spreadsAll50.push({ seq, spreadMs: Math.max(...times) - Math.min(...times) });
  } else if (uniqueCont.size === continuous.length) {
    const times = [...uniqueCont.values()].map((a) => a.recvPerf);
    spreads40.push({ seq, spreadMs: Math.max(...times) - Math.min(...times) });
  }
}

const allSpreads = [...spreadsAll50, ...spreads40].map((x) => x.spreadMs);
const full50SpreadVals = spreadsAll50.map((x) => x.spreadMs);

// Check sequence integrity for ALL 50 clients across expectedAll.
let continuousBad = 0;
let reconnectBad = 0;
let totalMissed = 0;
let totalRepeated = 0;
let totalOutOfOrder = 0;

for (const c of clients) {
  const { missed, repeated, outOfOrder } = analyzeSequence(c.seqs, expectedAll);
  totalMissed += missed.length;
  totalRepeated += repeated.length;
  totalOutOfOrder += outOfOrder;
  if (missed.length || repeated.length || outOfOrder) {
    if (c.reconnectingPhase) reconnectBad += 1;
    else continuousBad += 1;
  }
}

console.log('\n=== Live Delivery Results ===');
console.log(`New live balls observed: ${expectedAll.length} (${expectedAll[0] ?? 'none'}..${expectedAll.at(-1) ?? 'none'})`);

if (spreadsAll50.length > 0) {
  console.log(
    `First-to-last client spread (all ${CLIENT_COUNT} clients, ${spreadsAll50.length} ball(s)): ` +
      `median=${median(full50SpreadVals).toFixed(2)}ms, ` +
      `p95=${percentile(full50SpreadVals, 95).toFixed(2)}ms, ` +
      `max=${Math.max(...full50SpreadVals).toFixed(2)}ms`,
  );
  for (const s of spreadsAll50) {
    console.log(`  seq=${s.seq}: spread=${s.spreadMs.toFixed(2)}ms (all ${CLIENT_COUNT} clients)`);
  }
} else {
  console.log(`First-to-last client spread (all ${CLIENT_COUNT} clients): no ball seen by all ${CLIENT_COUNT} clients in Phase 1`);
}

if (spreads40.length > 0) {
  const vals40 = spreads40.map((x) => x.spreadMs);
  console.log(
    `First-to-last client spread (${continuous.length} continuous clients during reconnect window, ${spreads40.length} ball(s)): ` +
      `median=${median(vals40).toFixed(2)}ms, max=${Math.max(...vals40).toFixed(2)}ms`,
  );
}

if (hasServerTimestamp && serverDelays.length > 0) {
  console.log(
    `Server-create-to-client delay (clock-offset adjusted): ` +
      `median=${median(serverDelays).toFixed(2)}ms, max=${Math.max(...serverDelays).toFixed(2)}ms`,
  );
} else {
  console.log(
    'Server-create-to-client delay: UNMEASURED — ball messages contain no server creation timestamp (message contract was not changed).',
  );
  if (clock) {
    console.log(
      `  Network probe reference: /api/health minRTT=${clock.rttMs.toFixed(1)}ms (one-way est. ~${(clock.rttMs / 2).toFixed(1)}ms), ` +
        `HTTP Date clockOffset=${clock.offsetMs === null ? 'n/a' : `${clock.offsetMs.toFixed(0)}ms (±500ms precision)`}`,
    );
  }
}

console.log('\n=== Reconnect & Integrity Results ===');
console.log(`Continuous clients OK: ${continuous.length - continuousBad}/${continuous.length}`);
console.log(`Reconnected clients OK (after 10s disconnect): ${toReconnect.length - reconnectBad}/${toReconnect.length}`);
console.log(`Totals across all ${CLIENT_COUNT} clients: missed=${totalMissed}, repeated=${totalRepeated}, outOfOrder=${totalOutOfOrder}`);
console.log(
  `Replayed balls per reconnected client: min=${Math.min(...toReconnect.map((c) => c.replayedSeqs.length))}, ` +
    `max=${Math.max(...toReconnect.map((c) => c.replayedSeqs.length))}`,
);

console.log('\n=== What These Numbers Cannot Prove ===');
console.log('- Without a server creation timestamp inside each ball message, true server-create-to-client delay (including DB write and simulator timer jitter) cannot be directly measured.');
console.log('- HTTP Date headers only have 1-second resolution (±500ms uncertainty), so clock offset cannot certify sub-second one-way latency on its own.');
console.log('- Running all 50 clients from one laptop measures this machine and network path, not geographically distributed mobile networks or 100k concurrent fans.');

const maxSpread = allSpreads.length > 0 ? Math.max(...allSpreads) : Infinity;
const integrityOk =
  expectedAll.length > 0 &&
  totalMissed === 0 &&
  totalRepeated === 0 &&
  totalOutOfOrder === 0;
const spreadTargetOk = maxSpread <= TARGET_MS && spreadsAll50.length > 0;
const pass = integrityOk && spreadTargetOk;

console.log('\n=== 1-Second Target Verdict ===');
if (pass) {
  console.log(
    `PASS: fan-out spread max=${maxSpread.toFixed(2)}ms <= ${TARGET_MS}ms, ` +
      `0 missed / 0 repeated / 0 out-of-order across ${CLIENT_COUNT} clients (note: server-create-to-client delay is unmeasured without a ball timestamp).`,
  );
} else {
  console.log(
    `FAIL: maxSpread=${Number.isFinite(maxSpread) ? `${maxSpread.toFixed(2)}ms` : 'n/a'} (target <= ${TARGET_MS}ms), ` +
      `missed=${totalMissed}, repeated=${totalRepeated}, outOfOrder=${totalOutOfOrder}, ` +
      `full50Balls=${spreadsAll50.length}`,
  );
  process.exitCode = 1;
}
