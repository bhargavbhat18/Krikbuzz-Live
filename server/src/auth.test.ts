import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import WebSocket from 'ws';
import { createApp, MATCH, parseTrustProxy } from './app.ts';
import { validateDatabaseUrl, validateJwtSecret } from './auth.ts';
import type { Ball } from './cricket.ts';
import { seedAdmin } from './seed.ts';
import type { DbClientLike, PoolLike } from './simulator.ts';

const TEST_SECRET = 'test-jwt-secret-that-is-long-enough';

type UserRow = {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  role: 'fan' | 'admin';
};

class InMemoryPool implements PoolLike {
  users: UserRow[] = [];
  balls: { match_id: string; seq: number; data: Ball }[] = [];
  advisoryLocks = 0;
  private nextUserId = 1;
  private delayMs: number;
  private lockQueue: Promise<void> = Promise.resolve();

  constructor(delayMs = 0) {
    this.delayMs = delayMs;
  }

  private async maybeDelay() {
    if (this.delayMs > 0) {
      await new Promise((r) => setTimeout(r, this.delayMs));
    }
  }

  async connect(): Promise<DbClientLike & { release: () => void }> {
    let releaseTxLock: (() => void) | null = null;

    return {
      query: async (text: string, values: unknown[] = []) => {
        const sql = text.replace(/\s+/g, ' ').trim();
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          if (sql !== 'BEGIN' && releaseTxLock) {
            releaseTxLock();
            releaseTxLock = null;
          }
          return { rows: [] };
        }
        if (sql.startsWith('SELECT pg_advisory_xact_lock(')) {
          this.advisoryLocks += 1;
          const prev = this.lockQueue;
          let unlock!: () => void;
          this.lockQueue = new Promise<void>((resolve) => {
            unlock = resolve;
          });
          await prev;
          releaseTxLock = unlock;
          return { rows: [] };
        }
        return this.query(text, values);
      },
      release: () => {
        if (releaseTxLock) {
          releaseTxLock();
          releaseTxLock = null;
        }
      },
    };
  }

  async query(text: string, values: unknown[] = []): Promise<{ rows: any[] }> {
    const sql = text.replace(/\s+/g, ' ').trim();

    if (sql.startsWith('INSERT INTO users (name, email, password_hash) VALUES')) {
      const [name, email, password_hash] = values as [string, string, string];
      if (email !== email.toLowerCase()) {
        throw Object.assign(new Error('email must be lowercase'), { code: '23514' });
      }
      if (this.users.some((u) => u.email === email)) {
        throw Object.assign(new Error('duplicate key value violates unique constraint'), {
          code: '23505',
        });
      }
      const user: UserRow = { id: this.nextUserId++, name, email, password_hash, role: 'fan' };
      this.users.push(user);
      return { rows: [{ id: user.id, name: user.name, email: user.email, role: user.role }] };
    }

    if (sql.startsWith('INSERT INTO users (name, email, password_hash, role) VALUES')) {
      const [name, email, password_hash] = values as [string, string, string];
      if (email !== email.toLowerCase()) {
        throw Object.assign(new Error('email must be lowercase'), { code: '23514' });
      }
      const existing = this.users.find((u) => u.email === email);
      if (existing) {
        existing.name = name;
        existing.password_hash = password_hash;
        existing.role = 'admin';
        return {
          rows: [{ id: existing.id, name: existing.name, email: existing.email, role: existing.role }],
        };
      }
      const user: UserRow = { id: this.nextUserId++, name, email, password_hash, role: 'admin' };
      this.users.push(user);
      return { rows: [{ id: user.id, name: user.name, email: user.email, role: user.role }] };
    }

    if (sql.startsWith('SELECT id, name, email, password_hash, role FROM users WHERE email=$1')) {
      const [email] = values as [string];
      const user = this.users.find((u) => u.email === email);
      return { rows: user ? [{ ...user }] : [] };
    }

    if (sql.startsWith('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq')) {
      const [matchId, since] = values as [string, number];
      const rows = this.balls
        .filter((b) => b.match_id === matchId && b.seq > since)
        .sort((a, b) => a.seq - b.seq)
        .map((b) => ({ data: b.data }));
      return { rows };
    }

    if (sql.startsWith("SELECT data FROM balls WHERE match_id=$1 AND COALESCE((data->>'cycle')::int, 1)=$2 ORDER BY seq")) {
      const [matchId, cycle] = values as [string, number];
      const rows = this.balls
        .filter((b) => b.match_id === matchId && (b.data.cycle ?? 1) === cycle)
        .sort((a, b) => a.seq - b.seq)
        .map((b) => ({ data: b.data }));
      return { rows };
    }

    if (sql.startsWith('SELECT data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1')) {
      const [matchId] = values as [string];
      await this.maybeDelay();
      const rows = this.balls
        .filter((b) => b.match_id === matchId)
        .sort((a, b) => b.seq - a.seq)
        .slice(0, 1)
        .map((b) => ({ data: b.data }));
      return { rows };
    }

    if (sql.startsWith('INSERT INTO balls (match_id, seq, data) VALUES')) {
      const [matchId, seq, data] = values as [string, number, Ball];
      await this.maybeDelay();
      if (this.balls.some((b) => b.match_id === matchId && b.seq === seq)) {
        throw Object.assign(new Error('duplicate key value violates unique constraint'), {
          code: '23505',
        });
      }
      this.balls.push({ match_id: matchId, seq, data });
      return { rows: [] };
    }

    if (
      sql.startsWith("UPDATE predictions SET status = 'scored'") ||
      sql.startsWith("UPDATE predictions SET status = 'void'") ||
      sql.startsWith('INSERT INTO commentary') ||
      sql.startsWith('SELECT match_id, seq, line, source FROM commentary') ||
      sql.includes('innings_summaries')
    ) {
      return { rows: [] };
    }

    throw new Error(`Unexpected SQL in test pool: ${sql}`);
  }
}

async function startTestServer(options?: {
  dbDelayMs?: number;
  trustProxy?: boolean | number | string;
  authRateLimitMax?: number;
  authRateLimitWindowMs?: number;
  tickIntervalMs?: number;
}) {
  const db = new InMemoryPool(options?.dbDelayMs ?? 0);
  const instance = createApp({
    db,
    jwtSecret: TEST_SECRET,
    jwtExpiresIn: '1h',
    corsOrigin: 'http://localhost:3000',
    trustProxy: options?.trustProxy ?? false,
    authRateLimitMax: options?.authRateLimitMax ?? 100,
    authRateLimitWindowMs: options?.authRateLimitWindowMs ?? 60_000,
    nextOutcome: () => ({ runs: 1, extra: null, wicket: false }),
    tickIntervalMs: options?.tickIntervalMs ?? 60_000,
  });

  await new Promise<void>((resolve) => instance.server.listen(0, resolve));
  const { port } = instance.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const close = async () => {
    instance.stopSimulator();
    for (const client of instance.wss.clients) {
      client.close();
    }
    await new Promise<void>((resolve) => instance.wss.close(() => resolve()));
    await new Promise<void>((resolve) => instance.server.close(() => resolve()));
  };

  return { db, baseUrl, wsUrl, ...instance, close };
}

test('signup creates fan user with lowercase email, bcrypt hash, JWT with expiry, and ignores client role', async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '  Alice Fan  ',
        email: '  Alice@Example.COM  ',
        password: 'strongpassword',
        role: 'admin', // Must be ignored.
      }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { token: string; user: Record<string, unknown> };
    assert.equal(typeof body.token, 'string');
    assert.deepEqual(body.user, {
      id: 1,
      name: 'Alice Fan',
      email: 'alice@example.com',
      role: 'fan',
    });
    assert.equal('password_hash' in body.user, false);

    // Stored hash must be bcrypt, not plaintext.
    const stored = srv.db.users[0];
    assert.equal(stored.email, 'alice@example.com');
    assert.equal(stored.role, 'fan');
    assert.notEqual(stored.password_hash, 'strongpassword');
    assert.match(stored.password_hash, /^\$2[aby]\$/);
    assert.equal(await bcrypt.compare('strongpassword', stored.password_hash), true);

    // JWT must verify and carry an expiry.
    const decoded = jwt.verify(body.token, TEST_SECRET) as jwt.JwtPayload;
    assert.equal(decoded.sub, '1');
    assert.equal(decoded.role, 'fan');
    assert.equal(decoded.email, 'alice@example.com');
    assert.equal(typeof decoded.exp, 'number');
    assert.equal(typeof decoded.iat, 'number');
    assert.ok(decoded.exp! > decoded.iat!);
  } finally {
    await srv.close();
  }
});

test('signup returns 400 for invalid input and 409 for duplicate email (case-insensitive)', async () => {
  const srv = await startTestServer();
  try {
    const badCases = [
      { name: '', email: 'a@example.com', password: 'password123' },
      { name: 'Bob', email: 'not-an-email', password: 'password123' },
      { name: 'Bob', email: 'bob@example.com', password: 'short' },
      {},
    ];
    for (const payload of badCases) {
      const res = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 400);
    }

    const malformed = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    });
    assert.equal(malformed.status, 400);

    const first = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', email: 'bob@example.com', password: 'password123' }),
    });
    assert.equal(first.status, 201);

    const dup = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob 2', email: 'BOB@Example.com', password: 'password123' }),
    });
    assert.equal(dup.status, 409);
  } finally {
    await srv.close();
  }
});

test('login returns 200 for valid credentials, 400 for bad input, and 401 for wrong credentials', async () => {
  const srv = await startTestServer();
  try {
    const signup = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Cara', email: 'cara@example.com', password: 'password123' }),
    });
    assert.equal(signup.status, 201);

    const ok = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'CARA@Example.com', password: 'password123' }),
    });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { token: string; user: Record<string, unknown> };
    assert.equal(typeof body.token, 'string');
    assert.deepEqual(body.user, {
      id: 1,
      name: 'Cara',
      email: 'cara@example.com',
      role: 'fan',
    });

    const badInput = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'invalid', password: '' }),
    });
    assert.equal(badInput.status, 400);

    const wrongPass = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'cara@example.com', password: 'wrongpassword' }),
    });
    assert.equal(wrongPass.status, 401);

    const unknownUser = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'password123' }),
    });
    assert.equal(unknownUser.status, 401);
  } finally {
    await srv.close();
  }
});

test('admin seed script creates idempotent admin user and validates env vars', async () => {
  const srv = await startTestServer();
  try {
    await assert.rejects(() =>
      seedAdmin(srv.db, { ADMIN_EMAIL: 'bad', ADMIN_PASSWORD: 'short' }),
    );

    const first = await seedAdmin(srv.db, {
      ADMIN_NAME: 'Match Admin',
      ADMIN_EMAIL: 'ADMIN@Krikbuzz.local',
      ADMIN_PASSWORD: 'admin-password-123',
    });
    assert.deepEqual(first, {
      id: 1,
      name: 'Match Admin',
      email: 'admin@krikbuzz.local',
      role: 'admin',
    });

    const second = await seedAdmin(srv.db, {
      ADMIN_EMAIL: 'admin@krikbuzz.local',
      ADMIN_PASSWORD: 'admin-password-456',
    });
    assert.equal(second.id, first.id);
    assert.equal(srv.db.users.length, 1);

    const oldLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@krikbuzz.local', password: 'admin-password-123' }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@krikbuzz.local', password: 'admin-password-456' }),
    });
    assert.equal(newLogin.status, 200);
    const body = (await newLogin.json()) as { user: { role: string } };
    assert.equal(body.user.role, 'admin');
  } finally {
    await srv.close();
  }
});

test('simulate endpoint enforces 401, 403, 400 and allows admin (201)', async () => {
  const srv = await startTestServer();
  try {
    // Seed admin and sign up a fan who tries to escalate role.
    await seedAdmin(srv.db, {
      ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASSWORD: 'adminpassword123',
    });
    const fanRes = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Dan',
        email: 'dan@example.com',
        password: 'fanpassword123',
        role: 'admin',
      }),
    });
    const fanToken = ((await fanRes.json()) as { token: string }).token;

    const adminRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: 'adminpassword123' }),
    });
    const adminToken = ((await adminRes.json()) as { token: string }).token;

    // 401: missing token
    const noAuth = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/simulate`, { method: 'POST' });
    assert.equal(noAuth.status, 401);

    // 401: malformed header
    const badScheme = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/simulate`, {
      method: 'POST',
      headers: { authorization: `Token ${adminToken}` },
    });
    assert.equal(badScheme.status, 401);

    // 401: wrong secret
    const wrongSecretToken = jwt.sign({ sub: '1', email: 'admin@example.com', role: 'admin' }, 'wrong', {
      expiresIn: '1h',
    });
    const wrongSecret = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${wrongSecretToken}` },
    });
    assert.equal(wrongSecret.status, 401);

    // 401: expired token
    const expiredToken = jwt.sign(
      { sub: '1', email: 'admin@example.com', role: 'admin' },
      TEST_SECRET,
      { expiresIn: -10 },
    );
    const expired = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${expiredToken}` },
    });
    assert.equal(expired.status, 401);

    // 403: fan token
    const forbidden = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}` },
    });
    assert.equal(forbidden.status, 403);

    // 400: invalid match ID
    const badMatch = await fetch(`${srv.baseUrl}/api/matches/bad%20id/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(badMatch.status, 400);

    // 201: admin adds one ball
    const ok = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(ok.status, 201);
    const body = (await ok.json()) as { ball: Ball };
    assert.equal(body.ball.seq, 1);
    assert.equal(srv.db.balls.length, 1);
    assert.ok(srv.db.advisoryLocks >= 1);
  } finally {
    await srv.close();
  }
});

test('concurrent simulate requests and simulator loop produce no duplicate seq numbers', async () => {
  const srv = await startTestServer({ dbDelayMs: 10, tickIntervalMs: 5 });
  const ws = new WebSocket(`${srv.wsUrl}?matchId=${MATCH}&since=0`);
  const received: number[] = [];
  ws.on('message', (msg) => {
    const parsed = JSON.parse(msg.toString()) as { type?: string; seq?: number };
    if (parsed.type === 'ball' && typeof parsed.seq === 'number') {
      received.push(parsed.seq);
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    await seedAdmin(srv.db, {
      ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASSWORD: 'adminpassword123',
    });
    const login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: 'adminpassword123' }),
    });
    const adminToken = ((await login.json()) as { token: string }).token;

    // Start background simulator while firing 10 concurrent admin requests.
    srv.startSimulator();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(`${srv.baseUrl}/api/matches/${MATCH}/simulate`, {
          method: 'POST',
          headers: { authorization: `Bearer ${adminToken}` },
        }),
      ),
    );
    srv.stopSimulator();

    for (const res of responses) {
      assert.equal(res.status, 201);
    }

    // Give WebSocket a moment to receive the last broadcast.
    await new Promise((r) => setTimeout(r, 100));

    const storedSeqs = srv.db.balls
      .filter((b) => b.match_id === MATCH)
      .map((b) => b.seq)
      .sort((a, b) => a - b);

    assert.ok(storedSeqs.length >= 10);
    assert.deepEqual(
      storedSeqs,
      Array.from({ length: storedSeqs.length }, (_, i) => i + 1),
    );
    assert.equal(new Set(received).size, received.length);
    assert.deepEqual(
      received,
      Array.from({ length: received.length }, (_, i) => i + 1),
    );
  } finally {
    ws.close();
    await srv.close();
  }
});

test('signup and login are rate limited with 429', async () => {
  const srv = await startTestServer({ authRateLimitMax: 2, authRateLimitWindowMs: 60_000 });
  try {
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: `User ${i}`,
          email: `user${i}@example.com`,
          password: 'password123',
        }),
      });
      assert.equal(res.status, 201);
    }
    const signupLimited = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'User 3',
        email: 'user3@example.com',
        password: 'password123',
      }),
    });
    assert.equal(signupLimited.status, 429);

    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'user0@example.com', password: 'wrongpassword' }),
      });
      assert.equal(res.status, 401);
    }
    const loginLimited = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'user0@example.com', password: 'password123' }),
    });
    assert.equal(loginLimited.status, 429);
  } finally {
    await srv.close();
  }
});

test('existing health, matches, balls API and WebSocket replay remain unchanged', async () => {
  const srv = await startTestServer();
  try {
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });

    const matches = await fetch(`${srv.baseUrl}/api/matches`);
    assert.equal(matches.status, 200);
    assert.deepEqual(await matches.json(), {
      matches: [{ id: MATCH, name: 'Demo T20', status: 'live' }],
    });

    await srv.simulateBall(MATCH);
    await srv.simulateBall(MATCH);

    const ballsRes = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/balls?since=1`);
    assert.equal(ballsRes.status, 200);
    const { balls } = (await ballsRes.json()) as { balls: Ball[] };
    assert.equal(balls.length, 1);
    assert.equal(balls[0].seq, 2);

    const replayed: number[] = [];
    const ws = new WebSocket(`${srv.wsUrl}?matchId=${MATCH}&since=0`);
    await new Promise<void>((resolve, reject) => {
      ws.on('message', (msg) => {
        replayed.push((JSON.parse(msg.toString()) as Ball).seq);
        if (replayed.length === 2) resolve();
      });
      ws.once('error', reject);
    });
    ws.close();
    assert.deepEqual(replayed, [1, 2]);

    const scorecardRes = await fetch(`${srv.baseUrl}/api/matches/${MATCH}/scorecard`);
    assert.equal(scorecardRes.status, 200);
    const scorecard = (await scorecardRes.json()) as {
      total: number;
      overs: string;
      batting: unknown[];
      bowling: unknown[];
    };
    assert.equal(scorecard.total, 2);
    assert.equal(scorecard.overs, '0.2');
    assert.ok(scorecard.batting.length >= 2);
    assert.equal(scorecard.bowling.length, 1);
  } finally {
    await srv.close();
  }
});

test('CORS allows only the configured frontend origin', async () => {
  const srv = await startTestServer();
  try {
    const allowed = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { origin: 'http://localhost:3000' },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:3000');

    const preflightAllowed = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:3000',
        'access-control-request-method': 'POST',
      },
    });
    assert.equal(preflightAllowed.status, 204);
    assert.equal(
      preflightAllowed.headers.get('access-control-allow-origin'),
      'http://localhost:3000',
    );

    const blocked = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(blocked.headers.get('access-control-allow-origin'), null);

    const preflightBlocked = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
      },
    });
    assert.equal(preflightBlocked.status, 403);
    assert.equal(preflightBlocked.headers.get('access-control-allow-origin'), null);
  } finally {
    await srv.close();
  }
});

test('trustProxy separates rate-limit buckets per forwarded client IP', async () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy('0'), false);
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('true'), true);
  assert.equal(parseTrustProxy('loopback'), 'loopback');

  const srv = await startTestServer({
    trustProxy: 1,
    authRateLimitMax: 2,
    authRateLimitWindowMs: 60_000,
  });
  try {
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.10',
        },
        body: JSON.stringify({
          name: `ProxyA ${i}`,
          email: `proxya${i}@example.com`,
          password: 'password123',
        }),
      });
      assert.equal(res.status, 201);
    }

    const blockedA = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.10',
      },
      body: JSON.stringify({
        name: 'ProxyA Blocked',
        email: 'proxyablocked@example.com',
        password: 'password123',
      }),
    });
    assert.equal(blockedA.status, 429);

    // Different client IP behind the same reverse proxy gets its own rate limit bucket.
    const allowedB = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.20',
      },
      body: JSON.stringify({
        name: 'ProxyB Allowed',
        email: 'proxyballowed@example.com',
        password: 'password123',
      }),
    });
    assert.equal(allowedB.status, 201);
  } finally {
    await srv.close();
  }
});

test('DATABASE_URL and 32+ char JWT_SECRET are required', () => {
  assert.throws(() => validateDatabaseUrl(undefined));
  assert.throws(() => validateDatabaseUrl(''));
  assert.throws(() => validateDatabaseUrl('http://localhost:5432/krikbuzz'));
  assert.equal(
    validateDatabaseUrl('postgres://user:pass@localhost:5432/krikbuzz'),
    'postgres://user:pass@localhost:5432/krikbuzz',
  );
  assert.equal(
    validateDatabaseUrl('postgresql://user:pass@localhost:5432/krikbuzz'),
    'postgresql://user:pass@localhost:5432/krikbuzz',
  );

  assert.throws(() => validateJwtSecret(undefined));
  assert.throws(() => validateJwtSecret('too-short-secret'));
  assert.throws(() => validateJwtSecret('a'.repeat(31)));
  assert.equal(validateJwtSecret('a'.repeat(32)), 'a'.repeat(32));

  assert.throws(() => createApp({ db: new InMemoryPool(), jwtSecret: 'short' }));
});
