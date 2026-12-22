import { logAiFailure, readAiErrorCode } from './aiLog.ts';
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

export const COMMENTARY_TIMEOUT_MS = 2_000;
export const DEFAULT_COMMENTARY_AI_RPM = 12;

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
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
}): CommentaryGeneratorFn {
  const maxRpm = options.maxCallsPerMinute ?? DEFAULT_COMMENTARY_AI_RPM;
  const timeoutMs = options.timeoutMs ?? COMMENTARY_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;
  const nowFn = options.nowFn ?? Date.now;
  const callTimestamps: number[] = [];

  const pickProvider = (): 'groq' | 'gemini' | null => {
    const requested = options.provider?.trim().toLowerCase();
    if (requested === 'groq') return options.groqApiKey?.trim() ? 'groq' : null;
    if (requested === 'gemini') return options.geminiApiKey?.trim() ? 'gemini' : null;
    if (options.groqApiKey?.trim()) return 'groq';
    if (options.geminiApiKey?.trim()) return 'gemini';
    return null;
  };

  const canSpendBudget = (ball: Ball): boolean => {
    if (maxRpm <= 0) return false;
    const now = nowFn();
    const cutoff = now - 60_000;
    while (callTimestamps.length > 0 && callTimestamps[0] <= cutoff) {
      callTimestamps.shift();
    }
    if (callTimestamps.length >= maxRpm) return false;
    // Reserve the last 30% of free-tier commentary budget for key moments (wickets, 4s, 6s, end of over).
    if (!isKeyMoment(ball) && callTimestamps.length >= Math.max(1, Math.floor(maxRpm * 0.7))) {
      return false;
    }
    callTimestamps.push(now);
    return true;
  };

  return async (_matchId: string, ball: Ball) => {
    const fallback = () => ({ line: templateCommentary(ball), source: 'template' as const });

    const provider = pickProvider();
    if (!provider || !canSpendBudget(ball)) {
      return fallback();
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
        if (!res.ok) {
          const code = await readAiErrorCode(res);
          logAiFailure('commentary', provider, {
            status: res.status,
            code,
            elapsedMs: performance.now() - startedAt,
          });
          return fallback();
        }
        const data = (await res.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        line = data.choices?.[0]?.message?.content?.trim() ?? '';
      } else {
        const model = options.geminiModel?.trim() || 'gemini-2.0-flash';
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
        if (!res.ok) {
          const code = await readAiErrorCode(res);
          logAiFailure('commentary', provider, {
            status: res.status,
            code,
            elapsedMs: performance.now() - startedAt,
          });
          return fallback();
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
        return fallback();
      }
      return { line: cleaned, source: 'ai' as const };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      logAiFailure('commentary', provider, {
        status: null,
        code: isAbort ? 'timeout' : 'request_error',
        elapsedMs: performance.now() - startedAt,
      });
      return fallback();
    } finally {
      clearTimeout(timer);
    }
  };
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
