import { createServer } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { SignOptions } from 'jsonwebtoken';
import { WebSocketServer, WebSocket } from 'ws';
import {
  createRequireAuth,
  formatZodError,
  hashPassword,
  isUniqueViolation,
  loginSchema,
  matchIdSchema,
  requireAdmin,
  signToken,
  signupSchema,
  validateJwtSecret,
  verifyPassword,
  verifyToken,
  type PublicUser,
} from './auth.ts';
import {
  answerMatchQuestion,
  ASK_RATE_LIMIT_WINDOW_MS,
  askQuestionSchema,
  classifyAskWithKeywords,
  createAskClassifier,
  DEFAULT_ASK_RATE_LIMIT_MAX,
  type AskClassifierFn,
} from './ask.ts';
import {
  CHAT_HISTORY_LIMIT,
  CHAT_RATE_LIMIT_MAX,
  CHAT_RATE_LIMIT_WINDOW_MS,
  chatMessageSchema,
  createAiModerator,
  createUserRateLimiter,
  loadRecentChatMessages,
  mapChatRow,
  type ChatMessage,
  type ModeratorFn,
} from './chat.ts';
import { logTemplateFallback } from './aiLog.ts';
import {
  createBatchCommentaryGenerator,
  createCommentaryBatcher,
  DEFAULT_COMMENTARY_AI_RPD,
  DEFAULT_COMMENTARY_AI_RPM,
  DEFAULT_COMMENTARY_BATCH_SIZE,
  loadCommentarySince,
  saveCommentary,
  templateCommentary,
  type CommentaryGeneratorFn,
  type CommentaryMessage,
} from './commentary.ts';
import { computeScorecard, deriveStateFromBalls, isOver, type Ball, type Outcome } from './cricket.ts';
import {
  computeInningsFacts,
  createInningsSummaryGenerator,
  loadSummaries,
  saveInningsSummary,
  SUMMARY_HISTORY_LIMIT,
  summaryExists,
  templateInningsSummary,
  type SummaryGeneratorFn,
  type SummaryMessage,
} from './summary.ts';
import {
  checkPredictionAllowed,
  getOpenPredictionTarget,
  loadLeaderboard,
  loadUserPredictions,
  mapPredictionRow,
  predictionSchema,
  reconcilePendingPredictions,
} from './predictions.ts';
import {
  createClusterInstanceId,
  type ClusterAdapter,
  type ClusterEvent,
} from './cluster.ts';
import {
  createPushNotifier,
  deletePushSubscription,
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
  savePushSubscription,
  type PushNotifier,
} from './push.ts';
import { createSimulator, loadLatestCycleBalls, type PoolLike } from './simulator.ts';

export const MATCH = 'demo';

export type AppOptions = {
  db: PoolLike;
  jwtSecret: string;
  jwtExpiresIn?: SignOptions['expiresIn'];
  corsOrigin?: string;
  trustProxy?: boolean | number | string;
  authRateLimitWindowMs?: number;
  authRateLimitMax?: number;
  chatRateLimitMax?: number;
  chatRateLimitWindowMs?: number;
  chatModerator?: ModeratorFn;
  commentaryGenerator?: CommentaryGeneratorFn;
  summaryGenerator?: SummaryGeneratorFn;
  pushNotifier?: PushNotifier;
  cluster?: ClusterAdapter;
  instanceId?: string;
  askClassifier?: AskClassifierFn;
  askRateLimitMax?: number;
  askRateLimitWindowMs?: number;
  nextOutcome?: () => Outcome;
  tickIntervalMs?: number;
};

export function parseTrustProxy(value: string | undefined): boolean | number | string {
  const raw = value?.trim();
  if (!raw || raw === 'false' || raw === '0') return false;
  if (raw === 'true') return true;
  if (/^[1-9]\d*$/.test(raw)) return Number(raw);
  return raw;
}

const parseAllowedOrigins = (value: string): Set<string> =>
  new Set(
    value
      .split(',')
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter((origin) => origin.length > 0 && origin !== '*'),
  );

const toSeq = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : 0;
};

export function createApp({
  db,
  jwtSecret,
  jwtExpiresIn = '1h',
  corsOrigin = 'http://localhost:3000',
  trustProxy = false,
  authRateLimitWindowMs = 15 * 60 * 1000,
  authRateLimitMax = 20,
  chatRateLimitMax = CHAT_RATE_LIMIT_MAX,
  chatRateLimitWindowMs = CHAT_RATE_LIMIT_WINDOW_MS,
  chatModerator = createAiModerator({
    groqApiKey: process.env.GROQ_API_KEY,
    geminiApiKey: process.env.GEMINI_API_KEY,
    provider: process.env.MODERATION_PROVIDER || 'groq',
    groqModel: process.env.GROQ_MODEL,
    geminiModel: process.env.GEMINI_MODEL,
  }),
  commentaryGenerator,
  summaryGenerator = createInningsSummaryGenerator({
    groqApiKey: process.env.GROQ_API_KEY,
    geminiApiKey: process.env.GEMINI_API_KEY,
    provider: process.env.SUMMARY_PROVIDER || 'gemini',
    groqModel: process.env.GROQ_MODEL,
    geminiModel: process.env.GEMINI_MODEL,
  }),
  pushNotifier = createPushNotifier({
    db,
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT,
  }),
  cluster,
  instanceId = createClusterInstanceId(),
  askClassifier = createAskClassifier({
    groqApiKey: process.env.GROQ_API_KEY,
    geminiApiKey: process.env.GEMINI_API_KEY,
    provider: process.env.ASK_PROVIDER || 'groq',
    groqModel: process.env.GROQ_MODEL,
    geminiModel: process.env.GEMINI_MODEL,
  }),
  askRateLimitMax =
    Number(process.env.ASK_RATE_LIMIT_MAX) > 0
      ? Number(process.env.ASK_RATE_LIMIT_MAX)
      : DEFAULT_ASK_RATE_LIMIT_MAX,
  askRateLimitWindowMs = ASK_RATE_LIMIT_WINDOW_MS,
  nextOutcome,
  tickIntervalMs = 2000,
}: AppOptions) {
  validateJwtSecret(jwtSecret);

  const allowedOrigins = parseAllowedOrigins(corsOrigin);
  const isOriginAllowed = (origin: string | undefined): origin is string =>
    typeof origin === 'string' && allowedOrigins.has(origin.replace(/\/+$/, ''));

  const ballsSince = async (match: string, since: number): Promise<Ball[]> =>
    (
      await db.query('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq', [
        match,
        since,
      ])
    ).rows.map((r) => r.data);

  const clients = new Map<
    WebSocket,
    {
      match: string;
      visible: boolean;
      send: (b: Ball) => void;
      sendChat: (m: ChatMessage) => void;
      sendCommentary: (c: CommentaryMessage) => void;
      sendSummary: (s: SummaryMessage) => void;
    }
  >();

  const broadcastLocal = (matchId: string, ball: Ball) => {
    for (const c of clients.values()) {
      if (c.match === matchId) c.send(ball);
    }
  };

  const broadcastChatLocal = (matchId: string, message: ChatMessage) => {
    for (const c of clients.values()) {
      if (c.match === matchId) c.sendChat(message);
    }
  };

  const broadcastCommentaryLocal = (matchId: string, message: CommentaryMessage) => {
    for (const c of clients.values()) {
      if (c.match === matchId) c.sendCommentary(message);
    }
  };

  const broadcastSummaryLocal = (matchId: string, message: SummaryMessage) => {
    for (const c of clients.values()) {
      if (c.match === matchId) c.sendSummary(message);
    }
  };

  const publishCluster = (event: ClusterEvent) => {
    if (!cluster) return;
    void cluster.publish(event).catch(() => {
      // Never block or crash local live delivery if Redis publish transiently fails.
    });
  };

  const broadcast = (matchId: string, ball: Ball) => {
    broadcastLocal(matchId, ball);
    publishCluster({ kind: 'ball', matchId, payload: ball });
  };

  const broadcastChat = (matchId: string, message: ChatMessage) => {
    broadcastChatLocal(matchId, message);
    publishCluster({ kind: 'chat', matchId, payload: message });
  };

  const broadcastCommentary = (matchId: string, message: CommentaryMessage) => {
    broadcastCommentaryLocal(matchId, message);
    publishCluster({ kind: 'commentary', matchId, payload: message });
  };

  const broadcastSummary = (matchId: string, message: SummaryMessage) => {
    broadcastSummaryLocal(matchId, message);
    publishCluster({ kind: 'summary', matchId, payload: message });
  };

  let unsubscribeCluster: (() => void) | null = null;
  const clusterReady = cluster
    ? cluster
        .subscribe((event) => {
          if (event.kind === 'ball') {
            broadcastLocal(event.matchId, event.payload);
          } else if (event.kind === 'chat') {
            broadcastChatLocal(event.matchId, event.payload);
          } else if (event.kind === 'commentary') {
            broadcastCommentaryLocal(event.matchId, event.payload);
          } else if (event.kind === 'summary') {
            broadcastSummaryLocal(event.matchId, event.payload);
          }
        })
        .then((unsub) => {
          unsubscribeCluster = unsub;
        })
    : Promise.resolve();

  const chatLimiter = createUserRateLimiter(chatRateLimitMax, chatRateLimitWindowMs);
  const askLimiter = createUserRateLimiter(askRateLimitMax, askRateLimitWindowMs);

  const checkChatLimit = async (userId: number) => {
    if (cluster) {
      return cluster.checkRateLimit(`chat:${userId}`, chatRateLimitMax, chatRateLimitWindowMs);
    }
    return chatLimiter.check(userId);
  };

  const checkAskLimit = async (userId: number) => {
    if (cluster) {
      return cluster.checkRateLimit(`ask:${userId}`, askRateLimitMax, askRateLimitWindowMs);
    }
    return askLimiter.check(userId);
  };

  const inFlightSummaries = new Set<string>();

  const publishCommentary = async (
    matchId: string,
    seq: number,
    result: { line: string; source: 'ai' | 'template' },
  ) => {
    const msg: CommentaryMessage = {
      type: 'commentary',
      matchId,
      seq,
      line: result.line,
      source: result.source,
    };
    try {
      await saveCommentary(db, msg);
    } catch {
      // Do not crash if saving commentary fails.
    }
    broadcastCommentary(matchId, msg);
  };

  const isCustomCommentary = Boolean(commentaryGenerator);
  const batchCommentaryGenerator = createBatchCommentaryGenerator({
    groqApiKey: process.env.GROQ_API_KEY,
    geminiApiKey: process.env.GEMINI_API_KEY,
    provider: process.env.COMMENTARY_PROVIDER || 'gemini',
    groqModel: process.env.GROQ_MODEL,
    geminiModel: process.env.GEMINI_MODEL,
    maxCallsPerMinute:
      Number(process.env.COMMENTARY_AI_RPM) > 0
        ? Number(process.env.COMMENTARY_AI_RPM)
        : DEFAULT_COMMENTARY_AI_RPM,
    maxCallsPerDay:
      Number(process.env.COMMENTARY_AI_RPD) >= 0 && process.env.COMMENTARY_AI_RPD?.trim() !== ''
        ? Number(process.env.COMMENTARY_AI_RPD)
        : DEFAULT_COMMENTARY_AI_RPD,
  });

  const hasVisibleFans = (matchId: string): boolean => {
    for (const [socket, client] of clients.entries()) {
      if (client.match === matchId && client.visible && socket.readyState === WebSocket.OPEN) {
        return true;
      }
    }
    return false;
  };

  // Production path batches 1 request per over (fact-checked per ball) and only calls AI while a visible fan is connected.
  const commentaryBatcher = isCustomCommentary
    ? null
    : createCommentaryBatcher({
        batchSize:
          Number(process.env.COMMENTARY_AI_BATCH_SIZE) > 0
            ? Number(process.env.COMMENTARY_AI_BATCH_SIZE)
            : DEFAULT_COMMENTARY_BATCH_SIZE,
        batchGenerator: async (matchId, balls) => {
          if (!hasVisibleFans(matchId)) {
            return balls.map((ball) => {
              logTemplateFallback('commentary', 'no_visible_fans', { seq: ball.seq });
              return { seq: ball.seq, line: templateCommentary(ball), source: 'template' as const };
            });
          }
          return batchCommentaryGenerator(matchId, balls);
        },
        onResult: async (matchId, entry) => {
          await publishCommentary(matchId, entry.seq, { line: entry.line, source: entry.source });
        },
      });

  const generateAndBroadcastCommentary = async (matchId: string, ball: Ball) => {
    if (!commentaryGenerator) return;
    let result: { line: string; source: 'ai' | 'template' };
    try {
      result = await commentaryGenerator(matchId, ball);
    } catch {
      logTemplateFallback('commentary', 'generator_threw', { seq: ball.seq });
      result = { line: templateCommentary(ball), source: 'template' };
    }
    await publishCommentary(matchId, ball.seq, result);
  };

  const generateAndBroadcastSummary = async (
    matchId: string,
    cycle: number,
    innings: 1 | 2,
  ) => {
    const key = `${matchId}:${cycle}:${innings}`;
    if (inFlightSummaries.has(key)) return;
    inFlightSummaries.add(key);
    try {
      if (await summaryExists(db, matchId, cycle, innings)) return;

      const cycleBalls = (
        await db.query(
          "SELECT data FROM balls WHERE match_id=$1 AND COALESCE((data->>'cycle')::int, 1)=$2 ORDER BY seq",
          [matchId, cycle],
        )
      ).rows.map((r) => r.data as Partial<Ball>);

      const facts = computeInningsFacts(cycleBalls, cycle, innings, matchId);
      if (!facts) return;

      let content: { summary: string; highlights: [string, string, string]; source: 'ai' | 'template' };
      if (!isCustomCommentary && !hasVisibleFans(matchId)) {
        logTemplateFallback('summary', 'no_visible_fans');
        content = { ...templateInningsSummary(facts), source: 'template' };
      } else {
        try {
          content = await summaryGenerator(facts);
        } catch {
          logTemplateFallback('summary', 'generator_threw');
          content = { ...templateInningsSummary(facts), source: 'template' };
        }
      }

      const saved = await saveInningsSummary(db, {
        matchId,
        cycle,
        innings,
        battingTeam: facts.battingTeam,
        bowlingTeam: facts.bowlingTeam,
        summary: content.summary,
        highlights: content.highlights,
        source: content.source,
      });

      if (saved) {
        broadcastSummary(matchId, saved);
      }
    } catch {
      // Summary errors must never affect the live match feed.
    } finally {
      inFlightSummaries.delete(key);
    }
  };

  // Broadcast the ball FIRST so commentary, summary, and push never delay ball delivery.
  const { simulateBall, withMatchLock } = createSimulator(
    db,
    (matchId, ball) => {
      broadcast(matchId, ball);
      if (commentaryBatcher) {
        commentaryBatcher.enqueue(matchId, ball);
      } else {
        void generateAndBroadcastCommentary(matchId, ball);
      }
      if (isOver(ball)) {
        void generateAndBroadcastSummary(matchId, ball.cycle, ball.innings === 2 ? 2 : 1);
      }
      if (ball.wicket) {
        void pushNotifier.notifyWicket(matchId, ball).catch(() => undefined);
      }
    },
    nextOutcome,
  );

  const requireAuth = createRequireAuth(jwtSecret);

  const readOptionalUser = (authHeader: string | undefined) => {
    const match = typeof authHeader === 'string' ? /^Bearer\s+(\S+)$/i.exec(authHeader.trim()) : null;
    if (!match) return null;
    try {
      return verifyToken(match[1], jwtSecret);
    } catch {
      return null;
    }
  };

  const makeAuthLimiter = () =>
    rateLimit({
      windowMs: authRateLimitWindowMs,
      limit: authRateLimitMax,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (_req, res) => {
        res.status(429).json({ error: 'Too many requests, please try again later' });
      },
    });

  const signupLimiter = makeAuthLimiter();
  const loginLimiter = makeAuthLimiter();

  const app = express();
  app.set('trust proxy', trustProxy);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Vary', 'Origin');
      if (isOriginAllowed(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      } else if (req.method === 'OPTIONS') {
        res.status(403).json({ error: 'Origin not allowed' });
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => void res.json({ status: 'ok' }));
  app.get(
    '/api/matches',
    (_req, res) => void res.json({ matches: [{ id: MATCH, name: 'Demo T20', status: 'live' }] }),
  );
  app.get('/api/matches/:id/balls', async (req, res) => {
    try {
      res.json({ balls: await ballsSince(req.params.id, toSeq(req.query.since)) });
    } catch {
      res.status(500).json({ error: 'Could not load balls' });
    }
  });
  app.get('/api/matches/:id/scorecard', async (req, res) => {
    try {
      const { balls } = await loadLatestCycleBalls(db, req.params.id);
      res.json(computeScorecard(balls, req.params.id));
    } catch {
      res.status(500).json({ error: 'Could not load scorecard' });
    }
  });

  app.post('/api/auth/signup', signupLimiter, async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    const { name, email, password } = parsed.data;
    try {
      const passwordHash = await hashPassword(password);
      // Role is never accepted from the client; the DB default ('fan') is always applied.
      const result = await db.query(
        'INSERT INTO users (name, email, password_hash) VALUES ($1,$2,$3) RETURNING id, name, email, role',
        [name, email, passwordHash],
      );
      const user = result.rows[0] as PublicUser;
      const token = signToken(user, jwtSecret, jwtExpiresIn);
      res.status(201).json({
        token,
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: 'Email already registered' });
        return;
      }
      res.status(500).json({ error: 'Could not create user' });
    }
  });

  app.post('/api/auth/login', loginLimiter, async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    const { email, password } = parsed.data;
    try {
      const result = await db.query(
        'SELECT id, name, email, password_hash, role FROM users WHERE email=$1',
        [email],
      );
      const row = result.rows[0] as (PublicUser & { password_hash: string }) | undefined;
      if (!row || !(await verifyPassword(password, row.password_hash))) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const user: PublicUser = {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
      };
      const token = signToken(user, jwtSecret, jwtExpiresIn);
      res.json({ token, user });
    } catch {
      res.status(500).json({ error: 'Could not log in' });
    }
  });

  app.post('/api/matches/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    try {
      const ball = await simulateBall(parsedId.data);
      res.status(201).json({ ball });
    } catch {
      res.status(500).json({ error: 'Could not simulate ball' });
    }
  });

  app.get('/api/matches/:id/predictions', async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    const matchId = parsedId.data;
    const optionalUser = readOptionalUser(req.headers.authorization);
    try {
      const { balls } = await loadLatestCycleBalls(db, matchId);
      const { state } = deriveStateFromBalls(balls);
      const openOver = getOpenPredictionTarget(state, balls);
      const myPredictions = optionalUser
        ? await loadUserPredictions(db, matchId, optionalUser.id, [state.cycle, openOver.cycle])
        : [];
      res.json({ openOver, myPredictions });
    } catch {
      res.status(500).json({ error: 'Could not load predictions' });
    }
  });

  app.post('/api/matches/:id/predictions', requireAuth, async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    const parsedBody = predictionSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json(formatZodError(parsedBody.error));
      return;
    }
    const matchId = parsedId.data;
    const userId = req.user!.id;
    const { innings, over, bucket } = parsedBody.data;

    try {
      const outcome = await withMatchLock(matchId, async (client) => {
        const { balls } = await loadLatestCycleBalls(client, matchId);
        const { state } = deriveStateFromBalls(balls);
        const check = checkPredictionAllowed(state, balls, innings, over);
        if (!check.ok) {
          return { conflict: true as const, error: check.error };
        }
        // Cycle is strictly determined by the server inside the match lock.
        const insert = await client.query(
          `INSERT INTO predictions (user_id, match_id, cycle, innings, over_num, bucket)
           VALUES ($1,$2,$3,$4,$5,$6)
           RETURNING id, match_id, cycle, innings, over_num, bucket, status, actual_runs, points`,
          [userId, matchId, check.target.cycle, check.target.innings, check.target.over, bucket],
        );
        return { conflict: false as const, prediction: mapPredictionRow(insert.rows[0]) };
      });

      if (outcome.conflict) {
        res.status(409).json({ error: outcome.error });
        return;
      }
      res.status(201).json({ prediction: outcome.prediction });
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: 'Prediction already submitted for this over' });
        return;
      }
      res.status(500).json({ error: 'Could not save prediction' });
    }
  });

  app.get('/api/matches/:id/leaderboard', async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    try {
      const leaderboard = await loadLeaderboard(db, parsedId.data);
      res.json({ matchId: parsedId.data, leaderboard });
    } catch {
      res.status(500).json({ error: 'Could not load leaderboard' });
    }
  });

  app.get('/api/matches/:id/chat', async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    const rawLimit = Number(req.query.limit);
    const limit =
      Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, CHAT_HISTORY_LIMIT) : CHAT_HISTORY_LIMIT;
    try {
      const messages = await loadRecentChatMessages(db, parsedId.data, limit);
      res.json({ messages });
    } catch {
      res.status(500).json({ error: 'Could not load chat messages' });
    }
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    const parsedBody = chatMessageSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json(formatZodError(parsedBody.error));
      return;
    }

    const userId = req.user!.id;
    let rateCheck: { allowed: boolean; retryAfterSec?: number };
    try {
      rateCheck = await checkChatLimit(userId);
    } catch {
      res.status(503).json({ error: 'Rate limit service unavailable. Please try again shortly.' });
      return;
    }
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec ?? 1));
      res.status(429).json({
        error: 'Rate limit exceeded: max 5 messages per 10 seconds',
        retryAfterSec: rateCheck.retryAfterSec ?? 1,
      });
      return;
    }

    const matchId = parsedId.data;
    const text = parsedBody.data.text;

    const moderation = await chatModerator(text);
    if (moderation.status === 'block') {
      res.status(422).json({
        error: 'Message blocked by moderation policy',
        reason: moderation.reason,
      });
      return;
    }
    if (moderation.status === 'unavailable') {
      res.status(503).json({
        error: 'Moderation service unavailable. Message was not posted.',
      });
      return;
    }

    try {
      const userRes = await db.query('SELECT name FROM users WHERE id=$1', [userId]);
      const userName = userRes.rows[0]?.name as string | undefined;
      if (!userName) {
        res.status(401).json({ error: 'User account not found' });
        return;
      }

      const inserted = await db.query(
        'INSERT INTO chat_messages (match_id, user_id, user_name, text) VALUES ($1,$2,$3,$4) RETURNING id, match_id, user_name, text, created_at',
        [matchId, userId, userName, text],
      );
      const message = mapChatRow(inserted.rows[0]);
      broadcastChat(matchId, message);
      res.status(201).json({ message });
    } catch {
      res.status(500).json({ error: 'Could not save chat message' });
    }
  });

  app.get('/api/matches/:id/commentary', async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    try {
      const commentary = await loadCommentarySince(db, parsedId.data, toSeq(req.query.since));
      res.json({ commentary });
    } catch {
      res.status(500).json({ error: 'Could not load commentary' });
    }
  });

  app.get('/api/matches/:id/summaries', async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    const rawLimit = Number(req.query.limit);
    const limit =
      Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : SUMMARY_HISTORY_LIMIT;
    try {
      const summaries = await loadSummaries(db, parsedId.data, limit);
      res.json({ matchId: parsedId.data, summaries });
    } catch {
      res.status(500).json({ error: 'Could not load innings summaries' });
    }
  });

  app.get('/api/push/public-key', (_req, res) => {
    res.json({
      enabled: pushNotifier.enabled,
      publicKey: pushNotifier.publicKey,
    });
  });

  app.post('/api/matches/:id/push/subscribe', async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    if (!pushNotifier.enabled) {
      res.status(503).json({ error: 'Push notifications are not configured on the server' });
      return;
    }
    const parsedBody = pushSubscriptionSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json(formatZodError(parsedBody.error));
      return;
    }
    const optionalUser = readOptionalUser(req.headers.authorization);
    try {
      await savePushSubscription(db, parsedId.data, optionalUser?.id ?? null, {
        endpoint: parsedBody.data.endpoint,
        p256dh: parsedBody.data.keys.p256dh,
        auth: parsedBody.data.keys.auth,
      });
      res.status(201).json({ subscribed: true });
    } catch {
      res.status(500).json({ error: 'Could not save push subscription' });
    }
  });

  app.delete('/api/matches/:id/push/subscribe', async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    const parsedBody = pushUnsubscribeSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json(formatZodError(parsedBody.error));
      return;
    }
    try {
      await deletePushSubscription(db, parsedBody.data.endpoint);
      res.json({ subscribed: false });
    } catch {
      res.status(500).json({ error: 'Could not remove push subscription' });
    }
  });

  app.post('/api/matches/:id/ask', requireAuth, async (req, res) => {
    const parsedId = matchIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json(formatZodError(parsedId.error));
      return;
    }
    const parsedBody = askQuestionSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json(formatZodError(parsedBody.error));
      return;
    }
    let rateCheck: { allowed: boolean; retryAfterSec?: number };
    try {
      rateCheck = await checkAskLimit(req.user!.id);
    } catch {
      res.status(503).json({ error: 'Rate limit service unavailable. Please try again shortly.' });
      return;
    }
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec ?? 1));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait before asking another question.',
        retryAfterSec: rateCheck.retryAfterSec ?? 1,
      });
      return;
    }
    const classified = await askClassifier(parsedBody.data.question);
    const intent =
      classified.status === 'ok'
        ? classified.intent
        : classifyAskWithKeywords(parsedBody.data.question);
    if (!intent) {
      res.status(503).json({
        error: 'Question service is temporarily unavailable. Please try again shortly.',
      });
      return;
    }
    try {
      const { balls } = await loadLatestCycleBalls(db, parsedId.data);
      const answer = answerMatchQuestion(intent, balls, parsedId.data);
      res.json({ answer });
    } catch {
      res.status(500).json({ error: 'Could not answer question' });
    }
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof SyntaxError && 'status' in err && err.status === 400 && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON body' });
      return;
    }
    next(err);
  };
  app.use(errorHandler);

  const server = createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: (info, callback) => {
      const origin = info.origin;
      if (!origin || isOriginAllowed(origin)) {
        callback(true);
      } else {
        callback(false, 403, 'Origin not allowed');
      }
    },
  });

  const trackBounded = (set: Set<string>, key: string, max = 250) => {
    if (set.has(key)) return false;
    set.add(key);
    if (set.size > max) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    return true;
  };

  wss.on('connection', async (ws, req) => {
    const url = new URL(req.url!, 'http://x');
    const match = url.searchParams.get('matchId') ?? MATCH;
    let last = toSeq(url.searchParams.get('since'));
    const initialSince = last;
    let buffer: Ball[] | null = [];
    let backfilling = false;
    const seenChats = new Set<string>();
    const seenCommentary = new Set<string>();
    const seenSummaries = new Set<string>();

    const backfill = async () => {
      if (backfilling || ws.readyState !== WebSocket.OPEN) return;
      backfilling = true;
      try {
        const missed = await ballsSince(match, last);
        for (const b of missed) {
          if (b.seq > last && ws.readyState === WebSocket.OPEN) {
            last = b.seq;
            ws.send(JSON.stringify(b));
          }
        }
      } catch {
        // Retry on next delivery if transient DB error occurs.
      } finally {
        backfilling = false;
      }
    };

    const write = (b: Ball) => {
      if (b.seq <= last || ws.readyState !== WebSocket.OPEN) return;
      if (b.seq > last + 1) {
        void backfill();
        return;
      }
      last = b.seq;
      ws.send(JSON.stringify(b));
    };
    const writeCommentary = (c: CommentaryMessage) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!trackBounded(seenCommentary, String(c.seq))) return;
      ws.send(JSON.stringify(c));
    };
    // Register before reading history, so no ball falls in the gap.
    const clientEntry = {
      match,
      visible: true,
      send: (b: Ball) => (buffer ? buffer.push(b) : write(b)),
      sendChat: (m: ChatMessage) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (!trackBounded(seenChats, String(m.id))) return;
        ws.send(JSON.stringify(m));
      },
      sendCommentary: writeCommentary,
      sendSummary: (s: SummaryMessage) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (!trackBounded(seenSummaries, `${s.cycle}:${s.innings}`)) return;
        ws.send(JSON.stringify(s));
      },
    };
    clients.set(ws, clientEntry);
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { type?: unknown; visible?: unknown };
        if (msg?.type === 'visibility' && typeof msg.visible === 'boolean') {
          clientEntry.visible = msg.visible;
        }
      } catch {
        // Ignore non-JSON or unrecognized client messages.
      }
    });
    ws.on('close', () => clients.delete(ws));
    ws.on('error', () => ws.terminate());
    try {
      (await ballsSince(match, last)).forEach(write);
      buffer.sort((a, b) => a.seq - b.seq).forEach(write);
      buffer = null;
      try {
        (await loadCommentarySince(db, match, initialSince)).forEach(writeCommentary);
      } catch {
        // Commentary replay failure must not drop live ball stream.
      }
    } catch {
      ws.close(1011, 'replay failed');
    }
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let leaseTimer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let isLeader = false;

  const scheduleTick = (delayMs = tickIntervalMs) => {
    if (!running || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, delayMs);
  };

  const tick = async () => {
    if (!running) return;
    if (cluster) {
      let holds = false;
      try {
        holds = await cluster.tryAcquireOrRenewLease(MATCH, instanceId, cluster.leaseTtlMs);
      } catch {
        holds = false;
      }
      isLeader = holds;
      if (!holds) {
        return;
      }
    }
    try {
      await simulateBall(MATCH);
    } catch (e) {
      console.error('tick failed', e);
    }
    if (running && (!cluster || isLeader)) {
      scheduleTick(tickIntervalMs);
    }
  };

  const pollLease = async () => {
    if (!running || !cluster) return;
    try {
      const holds = await cluster.tryAcquireOrRenewLease(MATCH, instanceId, cluster.leaseTtlMs);
      const becameLeader = holds && !isLeader;
      isLeader = holds;
      if (becameLeader) {
        scheduleTick(0);
      } else if (!holds && timer) {
        clearTimeout(timer);
        timer = null;
      }
    } catch {
      isLeader = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }
  };

  const startSimulator = () => {
    if (running) return;
    running = true;
    if (!cluster) {
      isLeader = true;
      void tick();
      return;
    }
    void pollLease();
    leaseTimer = setInterval(() => {
      void pollLease();
    }, cluster.leaseRenewIntervalMs);
  };

  const stopSimulator = () => {
    running = false;
    const wasLeader = isLeader;
    isLeader = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (leaseTimer) {
      clearInterval(leaseTimer);
      leaseTimer = null;
    }
    if (cluster && wasLeader) {
      void cluster.releaseLease(MATCH, instanceId).catch(() => undefined);
    }
    commentaryBatcher?.stop();
  };

  const stopCluster = () => {
    unsubscribeCluster?.();
    unsubscribeCluster = null;
  };

  const reconcileMatch = (matchId: string) =>
    withMatchLock(matchId, async (client) => {
      const rows = (
        await client.query('SELECT data FROM balls WHERE match_id=$1 ORDER BY seq', [matchId])
      ).rows.map((r) => r.data as Partial<Ball>);
      await reconcilePendingPredictions(client, matchId, rows);
    });

  return {
    app,
    server,
    wss,
    simulateBall,
    withMatchLock,
    reconcileMatch,
    generateAndBroadcastSummary,
    startSimulator,
    stopSimulator,
    stopCluster,
    clusterReady,
    isLeader: () => isLeader,
  };
}
