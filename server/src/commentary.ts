import { z } from 'zod';
import { sharedAiBudget, type AiBudget } from './aiBudget.ts';
import { logAiFailure, logTemplateFallback, readAiErrorCode } from './aiLog.ts';
import { TEAMS, type Ball } from './cricket.ts';
import type { DbClientLike } from './simulator.ts';

export type CommentaryMessage = {
  type: 'commentary';
  matchId: string;
  seq: number;
  line: string;
  source: 'ai' | 'template';
};

export type CommentaryGeneratorFn = (
  matchId: string,
  ball: Ball,
) => Promise<{ line: string; source: 'ai' | 'template' }>;

export const COMMENTARY_TIMEOUT_MS = 3_500;
export const DEFAULT_GEMINI_COMMENTARY_MODEL = 'gemini-3.5-flash-lite';
// Safe defaults for Gemini Flash-Lite free tier (~15 RPM / ~500 RPD) with 1 batched request per over.
export const DEFAULT_COMMENTARY_AI_RPM = 12;
export const DEFAULT_COMMENTARY_AI_RPD = 450;
export const DEFAULT_COMMENTARY_BATCH_SIZE = 6;
export const DEFAULT_COMMENTARY_BATCH_WAIT_MS = 20_000;

const ALL_PLAYERS: readonly string[] = TEAMS.flatMap((t) => [...t.players]);

export function templateCommentary(ball: Ball): string {
  const overLabel = `${ball.over}.${ball.ball}`;
  const score = `${ball.battingTeam} ${ball.runs}/${ball.wickets}`;
  const extraType = ball.extraType ?? ball.extra ?? null;

  if (ball.wicket) {
    const how = ball.dismissalType ?? 'out';
    const outName = ball.playerOut ?? ball.striker;
    return `${overLabel}: WICKET! ${outName} is ${how} off ${ball.bowler}. ${score}.`;
  }
  if (extraType === 'wide') {
    return `${overLabel}: Wide ball from ${ball.bowler}, ${ball.extraRuns} extra run added. ${score}.`;
  }
  if (extraType === 'noball') {
    if (ball.runsOffBat > 0) {
      return `${overLabel}: No-ball by ${ball.bowler} and ${ball.striker} hits ${ball.runsOffBat} off the bat. ${score}.`;
    }
    return `${overLabel}: No-ball from ${ball.bowler}, ${ball.extraRuns} extra run added. ${score}.`;
  }
  if (ball.runsOffBat === 4) {
    return `${overLabel}: FOUR! ${ball.striker} beats the field off ${ball.bowler}. ${score}.`;
  }
  if (ball.runsOffBat === 6) {
    return `${overLabel}: SIX! ${ball.striker} launches ${ball.bowler} over the rope. ${score}.`;
  }
  if (ball.runsOffBat === 0) {
    return `${overLabel}: Dot ball. ${ball.striker} defends solidly against ${ball.bowler}. ${score}.`;
  }
  return `${overLabel}: ${ball.striker} picks up ${ball.runsOffBat} ${ball.runsOffBat === 1 ? 'run' : 'runs'} off ${ball.bowler}. ${score}.`;
}

function allowedNumbersForBall(ball: Ball): Set<string> {
  const nums = new Set<string>();
  const add = (n: number | null | undefined) => {
    if (typeof n !== 'number' || !Number.isFinite(n)) return;
    nums.add(String(n));
    nums.add(n.toFixed(1));
    nums.add(n.toFixed(2));
    // Also strip trailing zeros (e.g., 6.00 -> 6).
    nums.add(String(Number(n.toFixed(2))));
  };

  add(ball.over);
  add(ball.over + 1);
  add(ball.ball);
  add(ball.innings);
  add(ball.runsOffBat);
  add(ball.extraRuns);
  add(ball.runsOffBat + ball.extraRuns);
  add(ball.runs);
  add(ball.wickets);
  add(ball.legalBalls);
  add(ball.runRate);
  add(ball.target);
  nums.add(`${ball.over}.${ball.ball}`);
  return nums;
}

/**
 * Verifies an AI-generated commentary line against the ball's exact data.
 * Rejects hallucinated numbers, wrong players, or mismatched wicket/boundary claims.
 */
export function factCheckCommentary(line: string, ball: Ball): { ok: boolean; reason?: string } {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 220 || trimmed.includes('\n')) {
    return { ok: false, reason: 'invalid length or multiline' };
  }

  // Every numeric token in the line must match a fact from this single ball.
  const allowedNums = allowedNumbersForBall(ball);
  const foundNums = trimmed.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const token of foundNums) {
    const normalized = String(Number(token));
    if (!allowedNums.has(token) && !allowedNums.has(normalized)) {
      return { ok: false, reason: `unexpected number: ${token}` };
    }
  }

  // Any player name mentioned must actually be involved in this ball.
  const lower = trimmed.toLowerCase();
  const participants = new Set(
    [ball.striker, ball.nonStriker, ball.bowler, ball.playerOut]
      .filter((n): n is string => typeof n === 'string' && n.length > 0)
      .map((n) => n.toLowerCase()),
  );
  for (const player of ALL_PLAYERS) {
    if (lower.includes(player.toLowerCase()) && !participants.has(player.toLowerCase())) {
      return { ok: false, reason: `unexpected player: ${player}` };
    }
  }

  // Wicket consistency check.
  const claimsWicket = /\b(wicket|bowled him|dismissed|lbw|caught out|got him|out!)\b/i.test(trimmed);
  if (ball.wicket && !/\b(wicket|out|bowled|caught|lbw|dismissed|gone|strikes)\b/i.test(trimmed)) {
    return { ok: false, reason: 'missing wicket mention' };
  }
  if (!ball.wicket && claimsWicket) {
    return { ok: false, reason: 'false wicket mention' };
  }

  // Boundary consistency check (on non-extra balls).
  const isExtra = (ball.extraType ?? ball.extra ?? null) !== null;
  if (!isExtra && ball.runsOffBat === 4 && /\b(six|maximum)\b/i.test(trimmed)) {
    return { ok: false, reason: 'false six mention on a four' };
  }
  if (!isExtra && ball.runsOffBat === 6 && /\b(four|boundary)\b/i.test(trimmed) && !/\bsix\b/i.test(trimmed)) {
    return { ok: false, reason: 'false four mention on a six' };
  }

  return { ok: true };
}

function isKeyMoment(ball: Ball): boolean {
  return (
    ball.wicket ||
    ball.runsOffBat === 4 ||
    ball.runsOffBat === 6 ||
    ((ball.extraType ?? ball.extra ?? null) === null && ball.legalBalls % 6 === 0)
  );
}

const COMMENTARY_SYSTEM_PROMPT = [
  'You are a crisp live cricket commentator.',
  'Write exactly ONE short commentary sentence (max 25 words) describing ONLY the single ball provided as JSON.',
  'Do NOT invent any numbers, stats, players, fielding details, or history not present in the JSON.',
  'Use the exact player names from the JSON. Do not include hashtags or quotes.',
].join(' ');

export function createCommentaryGenerator(options: {
  groqApiKey?: string;
  geminiApiKey?: string;
  provider?: string;
  groqModel?: string;
  geminiModel?: string;
  maxCallsPerMinute?: number;
  maxCallsPerDay?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
  budget?: AiBudget;
}): CommentaryGeneratorFn {
  const maxRpm = options.maxCallsPerMinute ?? DEFAULT_COMMENTARY_AI_RPM;
  const maxRpd = options.maxCallsPerDay ?? DEFAULT_COMMENTARY_AI_RPD;
  const timeoutMs = options.timeoutMs ?? COMMENTARY_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;
  const nowFn = options.nowFn ?? Date.now;
  const budget = options.budget ?? sharedAiBudget;
  const callTimestamps: number[] = [];
  const dailyTimestamps: number[] = [];

  const pickProvider = (): 'groq' | 'gemini' | null => {
    const requested = options.provider?.trim().toLowerCase();
    if (requested === 'groq') return options.groqApiKey?.trim() ? 'groq' : null;
    if (requested === 'gemini') return options.geminiApiKey?.trim() ? 'gemini' : null;
    if (options.groqApiKey?.trim()) return 'groq';
    if (options.geminiApiKey?.trim()) return 'gemini';
    return null;
  };

  const canSpendBudget = (ball: Ball): { ok: true } | { ok: false; reason: string } => {
    if (maxRpm <= 0) return { ok: false, reason: 'rpm_disabled' };
    const now = nowFn();
    const minCutoff = now - 60_000;
    while (callTimestamps.length > 0 && callTimestamps[0] <= minCutoff) {
      callTimestamps.shift();
    }
    const dayCutoff = now - 86_400_000;
    while (dailyTimestamps.length > 0 && dailyTimestamps[0] <= dayCutoff) {
      dailyTimestamps.shift();
    }
    if (callTimestamps.length >= maxRpm) {
      return { ok: false, reason: 'rpm_limit_reached' };
    }
    if (maxRpd > 0 && dailyTimestamps.length >= maxRpd) {
      return { ok: false, reason: 'rpd_limit_reached' };
    }
    // Only reserve the last 30% of RPM for key moments when RPM is explicitly constrained (<= 20).
    if (
      maxRpm <= 20 &&
      !isKeyMoment(ball) &&
      callTimestamps.length >= Math.max(1, Math.floor(maxRpm * 0.7))
    ) {
      return { ok: false, reason: 'rpm_key_moment_reserve' };
    }
    callTimestamps.push(now);
    dailyTimestamps.push(now);
    return { ok: true };
  };

  return async (_matchId: string, ball: Ball) => {
    const fallback = (reason: string, detail?: string) => {
      logTemplateFallback('commentary', reason, { seq: ball.seq, detail });
      return { line: templateCommentary(ball), source: 'template' as const };
    };

    const provider = pickProvider();
    if (!provider) {
      return fallback('no_provider_configured');
    }
    const lowPriority = budget.checkLowPriority(provider);
    if (!lowPriority.allowed) {
      return fallback(lowPriority.reason);
    }
    const localBudget = canSpendBudget(ball);
    if (!localBudget.ok) {
      return fallback(localBudget.reason);
    }

    const ballFacts = JSON.stringify({
      over: `${ball.over}.${ball.ball}`,
      battingTeam: ball.battingTeam,
      striker: ball.striker,
      bowler: ball.bowler,
      runsOffBat: ball.runsOffBat,
      extraType: ball.extraType,
      extraRuns: ball.extraRuns,
      wicket: ball.wicket,
      dismissalType: ball.dismissalType,
      playerOut: ball.playerOut,
      score: `${ball.runs}/${ball.wickets}`,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = performance.now();
    try {
      let line = '';
      if (provider === 'groq') {
        const model = options.groqModel?.trim() || 'openai/gpt-oss-20b';
        const isReasoningModel = model.includes('gpt-oss');
        const res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${options.groqApiKey!.trim()}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.3,
            max_completion_tokens: isReasoningModel ? 512 : 70,
            ...(isReasoningModel ? { reasoning_effort: 'low' } : {}),
            messages: [
              { role: 'system', content: COMMENTARY_SYSTEM_PROMPT },
              { role: 'user', content: ballFacts },
            ],
          }),
          signal: controller.signal,
        });
        budget.observeResponse(provider, res.status, res.headers);
        if (!res.ok) {
          const code = await readAiErrorCode(res);
          logAiFailure('commentary', provider, {
            status: res.status,
            code,
            elapsedMs: performance.now() - startedAt,
          });
          return fallback(`http_${res.status}`, code);
        }
        const data = (await res.json()) as {
          choices?: { message?: { content?: string } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        budget.recordUsage(provider, data.usage);
        line = data.choices?.[0]?.message?.content?.trim() ?? '';
      } else {
        const model = options.geminiModel?.trim() || DEFAULT_GEMINI_COMMENTARY_MODEL;
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(options.geminiApiKey!.trim())}`;
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: COMMENTARY_SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: ballFacts }] }],
            generationConfig: { temperature: 0.3, maxOutputTokens: 70 },
          }),
          signal: controller.signal,
        });
        budget.observeResponse(provider, res.status, res.headers);
        if (!res.ok) {
          const code = await readAiErrorCode(res);
          logAiFailure('commentary', provider, {
            status: res.status,
            code,
            elapsedMs: performance.now() - startedAt,
          });
          return fallback(`http_${res.status}`, code);
        }
        const data = (await res.json()) as {
          candidates?: { content?: { parts?: { text?: string }[] } }[];
        };
        line = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
      }

      const cleaned = line.replace(/^["']|["']$/g, '').trim();
      const check = factCheckCommentary(cleaned, ball);
      if (!check.ok) {
        logAiFailure('commentary', provider, {
          status: 200,
          code: 'fact_check_failed',
          elapsedMs: performance.now() - startedAt,
        });
        return fallback('fact_check_failed', check.reason);
      }
      return { line: cleaned, source: 'ai' as const };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const code = isAbort ? 'timeout' : 'request_error';
      logAiFailure('commentary', provider, {
        status: null,
        code,
        elapsedMs: performance.now() - startedAt,
      });
      return fallback(code);
    } finally {
      clearTimeout(timer);
    }
  };
}

export type CommentaryBatchGeneratorFn = (
  matchId: string,
  balls: readonly Ball[],
) => Promise<{ seq: number; line: string; source: 'ai' | 'template' }[]>;

const batchResponseSchema = z.object({
  lines: z.array(
    z.object({
      seq: z.number().int(),
      line: z.string(),
    }),
  ),
});

const BATCH_COMMENTARY_SYSTEM_PROMPT = [
  'You are a crisp live cricket commentator.',
  'Given a JSON array of deliveries ("balls"), write exactly ONE short commentary sentence (max 16 words) for EACH delivery.',
  'Do NOT invent any numbers, stats, players, fielding details, or history not present in that ball object.',
  'Use exact player names from each ball. Respond ONLY with raw valid JSON (no markdown fences): {"lines":[{"seq":<seq>,"line":"..."}]}.',
].join(' ');

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

export function createBatchCommentaryGenerator(options: {
  groqApiKey?: string;
  geminiApiKey?: string;
  provider?: string;
  groqModel?: string;
  geminiModel?: string;
  maxCallsPerMinute?: number;
  maxCallsPerDay?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
  budget?: AiBudget;
}): CommentaryBatchGeneratorFn {
  const maxRpm = options.maxCallsPerMinute ?? DEFAULT_COMMENTARY_AI_RPM;
  const maxRpd = options.maxCallsPerDay ?? DEFAULT_COMMENTARY_AI_RPD;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchFn = options.fetchImpl ?? fetch;
  const nowFn = options.nowFn ?? Date.now;
  const budget = options.budget ?? sharedAiBudget;
  const minuteHits: number[] = [];
  const dayHits: number[] = [];

  const pickProvider = (): 'groq' | 'gemini' | null => {
    const requested = options.provider?.trim().toLowerCase() || 'gemini';
    if (requested === 'gemini') return options.geminiApiKey?.trim() ? 'gemini' : null;
    if (requested === 'groq') return options.groqApiKey?.trim() ? 'groq' : null;
    return null;
  };

  const canSpend = (): { ok: true } | { ok: false; reason: string } => {
    if (maxRpm <= 0) return { ok: false, reason: 'rpm_disabled' };
    const now = nowFn();
    while (minuteHits.length > 0 && minuteHits[0] <= now - 60_000) minuteHits.shift();
    while (dayHits.length > 0 && dayHits[0] <= now - 86_400_000) dayHits.shift();
    if (minuteHits.length >= maxRpm) return { ok: false, reason: 'rpm_limit_reached' };
    if (maxRpd > 0 && dayHits.length >= maxRpd) return { ok: false, reason: 'rpd_limit_reached' };
    minuteHits.push(now);
    dayHits.push(now);
    return { ok: true };
  };

  return async (_matchId, balls) => {
    const fallbackAll = (reason: string, detail?: string) =>
      balls.map((ball) => {
        logTemplateFallback('commentary', reason, { seq: ball.seq, detail });
        return { seq: ball.seq, line: templateCommentary(ball), source: 'template' as const };
      });

    if (balls.length === 0) return [];
    const provider = pickProvider();
    if (!provider) {
      return fallbackAll('no_provider_configured');
    }
    const lowPriority = budget.checkLowPriority(provider);
    if (!lowPriority.allowed) {
      return fallbackAll(lowPriority.reason);
    }
    const localBudget = canSpend();
    if (!localBudget.ok) {
      return fallbackAll(localBudget.reason);
    }

    const payload = JSON.stringify({
      balls: balls.map((ball) => ({
        seq: ball.seq,
        over: `${ball.over}.${ball.ball}`,
        battingTeam: ball.battingTeam,
        striker: ball.striker,
        bowler: ball.bowler,
        runsOffBat: ball.runsOffBat,
        extraType: ball.extraType,
        extraRuns: ball.extraRuns,
        wicket: ball.wicket,
        dismissalType: ball.dismissalType,
        playerOut: ball.playerOut,
        score: `${ball.runs}/${ball.wickets}`,
      })),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = performance.now();
    try {
      let rawText = '';
      if (provider === 'groq') {
        const model = options.groqModel?.trim() || 'openai/gpt-oss-20b';
        const isReasoningModel = model.includes('gpt-oss');
        const res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${options.groqApiKey!.trim()}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            max_completion_tokens: isReasoningModel ? 768 : 350,
            ...(isReasoningModel ? { reasoning_effort: 'low' } : {}),
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: BATCH_COMMENTARY_SYSTEM_PROMPT },
              { role: 'user', content: payload },
            ],
          }),
          signal: controller.signal,
        });
        budget.observeResponse(provider, res.status, res.headers);
        if (!res.ok) {
          const code = await readAiErrorCode(res);
          logAiFailure('commentary', provider, {
            status: res.status,
            code,
            elapsedMs: performance.now() - startedAt,
          });
          return fallbackAll(`http_${res.status}`, code);
        }
        const data = (await res.json()) as {
          choices?: { message?: { content?: string } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        budget.recordUsage(provider, data.usage);
        rawText = data.choices?.[0]?.message?.content ?? '';
      } else {
        const model = options.geminiModel?.trim() || DEFAULT_GEMINI_COMMENTARY_MODEL;
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(options.geminiApiKey!.trim())}`;
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: BATCH_COMMENTARY_SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: payload }] }],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 1024,
              responseMimeType: 'application/json',
            },
          }),
          signal: controller.signal,
        });
        budget.observeResponse(provider, res.status, res.headers);
        if (!res.ok) {
          const code = await readAiErrorCode(res);
          logAiFailure('commentary', provider, {
            status: res.status,
            code,
            elapsedMs: performance.now() - startedAt,
          });
          return fallbackAll(`http_${res.status}`, code);
        }
        const data = (await res.json()) as {
          candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
        };
        if (data.usageMetadata) {
          budget.recordUsage(provider, {
            prompt_tokens: data.usageMetadata.promptTokenCount,
            completion_tokens: data.usageMetadata.candidatesTokenCount,
            total_tokens: data.usageMetadata.totalTokenCount,
          });
        }
        if (data.candidates?.[0]?.finishReason === 'MAX_TOKENS') {
          logAiFailure('commentary', provider, {
            status: 200,
            code: 'max_tokens',
            elapsedMs: performance.now() - startedAt,
          });
          return fallbackAll('max_tokens');
        }
        rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      }

      const parsed = batchResponseSchema.safeParse(JSON.parse(stripJsonCodeFences(rawText)));
      if (!parsed.success) {
        logAiFailure('commentary', provider, {
          status: 200,
          code: 'invalid_schema',
          elapsedMs: performance.now() - startedAt,
        });
        return fallbackAll('invalid_schema');
      }

      const bySeq = new Map(parsed.data.lines.map((entry) => [entry.seq, entry.line]));
      return balls.map((ball) => {
        const candidate = bySeq.get(ball.seq)?.replace(/^["']|["']$/g, '').trim() ?? '';
        if (!candidate) {
          logTemplateFallback('commentary', 'missing_in_batch', { seq: ball.seq });
          return { seq: ball.seq, line: templateCommentary(ball), source: 'template' as const };
        }
        const check = factCheckCommentary(candidate, ball);
        if (!check.ok) {
          logTemplateFallback('commentary', 'fact_check_failed', {
            seq: ball.seq,
            detail: check.reason,
          });
          return { seq: ball.seq, line: templateCommentary(ball), source: 'template' as const };
        }
        return { seq: ball.seq, line: candidate, source: 'ai' as const };
      });
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const code = isAbort ? 'timeout' : err instanceof SyntaxError ? 'invalid_json' : 'request_error';
      logAiFailure('commentary', provider, {
        status: null,
        code,
        elapsedMs: performance.now() - startedAt,
      });
      return fallbackAll(code);
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createCommentaryBatcher(options: {
  batchGenerator: CommentaryBatchGeneratorFn;
  onResult: (matchId: string, entry: { seq: number; line: string; source: 'ai' | 'template' }) => Promise<void>;
  batchSize?: number;
  maxWaitMs?: number;
}) {
  const batchSize = options.batchSize ?? DEFAULT_COMMENTARY_BATCH_SIZE;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_COMMENTARY_BATCH_WAIT_MS;
  const pending = new Map<string, { balls: Ball[]; timer: ReturnType<typeof setTimeout> | null }>();

  const flush = async (matchId: string) => {
    const slot = pending.get(matchId);
    if (!slot || slot.balls.length === 0) return;
    if (slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
    const batch = slot.balls.splice(0, slot.balls.length);
    let results: { seq: number; line: string; source: 'ai' | 'template' }[];
    try {
      results = await options.batchGenerator(matchId, batch);
    } catch {
      results = batch.map((ball) => ({ seq: ball.seq, line: templateCommentary(ball), source: 'template' }));
    }
    for (const entry of results) {
      await options.onResult(matchId, entry);
    }
  };

  const enqueue = (matchId: string, ball: Ball) => {
    let slot = pending.get(matchId);
    if (!slot) {
      slot = { balls: [], timer: null };
      pending.set(matchId, slot);
    }
    slot.balls.push(ball);
    const isEndOfOver =
      (ball.extraType ?? ball.extra ?? null) === null && ball.legalBalls > 0 && ball.legalBalls % 6 === 0;
    if (slot.balls.length >= batchSize || isEndOfOver || ball.wickets >= 10) {
      void flush(matchId);
      return;
    }
    if (!slot.timer) {
      slot.timer = setTimeout(() => {
        void flush(matchId);
      }, maxWaitMs);
      slot.timer.unref?.();
    }
  };

  const stop = () => {
    for (const slot of pending.values()) {
      if (slot.timer) {
        clearTimeout(slot.timer);
        slot.timer = null;
      }
    }
    pending.clear();
  };

  return { enqueue, flush, stop };
}

export function mapCommentaryRow(row: any): CommentaryMessage {
  return {
    type: 'commentary',
    matchId: String(row.match_id),
    seq: Number(row.seq),
    line: String(row.line),
    source: row.source === 'ai' ? 'ai' : 'template',
  };
}

export async function saveCommentary(
  client: DbClientLike,
  msg: CommentaryMessage,
): Promise<void> {
  await client.query(
    `INSERT INTO commentary (match_id, seq, line, source)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (match_id, seq) DO NOTHING`,
    [msg.matchId, msg.seq, msg.line, msg.source],
  );
}

export async function loadCommentarySince(
  client: DbClientLike,
  matchId: string,
  since: number,
): Promise<CommentaryMessage[]> {
  const result = await client.query(
    `SELECT match_id, seq, line, source
     FROM commentary
     WHERE match_id = $1 AND seq > $2
     ORDER BY seq ASC`,
    [matchId, since],
  );
  return result.rows.map(mapCommentaryRow);
}
