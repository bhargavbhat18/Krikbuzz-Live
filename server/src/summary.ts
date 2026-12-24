import { z } from 'zod';
import { sharedAiBudget, type AiBudget } from './aiBudget.ts';
import { logAiFailure, logTemplateFallback, readAiErrorCode } from './aiLog.ts';
import { computeScorecard, TEAMS, type Ball } from './cricket.ts';
import { computeOverRuns } from './predictions.ts';
import type { DbClientLike } from './simulator.ts';

export type SummaryHighlightFacts = {
  over: number; // 0-indexed
  displayOver: number; // 1-indexed
  runs: number;
  wickets: number;
};

export type InningsFacts = {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  total: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
  targetReached: boolean;
  extras: { total: number; wides: number; noballs: number };
  topScorers: { player: string; runs: number; balls: number; fours: number; sixes: number }[];
  bestBowlers: { player: string; wickets: number; runs: number; overs: string; economy: number }[];
  bigOvers: SummaryHighlightFacts[];
};

export type SummaryContent = {
  summary: string;
  highlights: [string, string, string];
};

export type SummaryMessage = {
  type: 'summary';
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  summary: string;
  highlights: [string, string, string];
  source: 'ai' | 'template';
  createdAt: string;
};

export type SummaryGeneratorFn = (
  facts: InningsFacts,
) => Promise<{ summary: string; highlights: [string, string, string]; source: 'ai' | 'template' }>;

export const SUMMARY_TIMEOUT_MS = 3_000;
export const SUMMARY_HISTORY_LIMIT = 20;

const ALL_PLAYERS: readonly string[] = TEAMS.flatMap((t) => [...t.players]);

const aiSummarySchema = z.object({
  summary: z.string().trim().min(1).max(280),
  highlights: z.array(z.string().trim().min(1).max(180)).length(3),
});

function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

export function computeInningsFacts(
  cycleBalls: readonly Partial<Ball>[],
  cycle: number,
  innings: 1 | 2,
  matchId = 'demo',
): InningsFacts | null {
  const filtered = cycleBalls
    .filter(
      (b): b is Partial<Ball> & { seq: number } =>
        typeof b?.seq === 'number' && (b.cycle ?? cycle) === cycle,
    )
    .sort((a, b) => a.seq - b.seq);

  const innBalls = filtered.filter((b) => b.innings === innings);
  if (innBalls.length === 0) return null;

  const scorecard = computeScorecard(filtered, matchId);
  const inn = scorecard.innings.find((i) => i.innings === innings);
  if (!inn) return null;

  const topScorers = (() => {
    if (inn.batting.length === 0) return [];
    const maxRuns = Math.max(...inn.batting.map((b) => b.runs));
    return inn.batting
      .filter((b) => b.runs === maxRuns)
      .map(({ player, runs, balls, fours, sixes }) => ({ player, runs, balls, fours, sixes }));
  })();

  const bestBowlers = (() => {
    if (inn.bowling.length === 0) return [];
    const maxWickets = Math.max(...inn.bowling.map((b) => b.wickets));
    const topWicketTakers = inn.bowling.filter((b) => b.wickets === maxWickets);
    const minRuns = Math.min(...topWicketTakers.map((b) => b.runs));
    return topWicketTakers
      .filter((b) => b.runs === minRuns)
      .map(({ player, wickets, runs, overs, economy }) => ({
        player,
        wickets,
        runs,
        overs,
        economy,
      }));
  })();

  const overNums = [...new Set(innBalls.map((b) => b.over).filter((o): o is number => typeof o === 'number'))];
  const bigOvers = overNums
    .map((over) => {
      const overBalls = innBalls.filter((b) => b.over === over);
      return {
        over,
        displayOver: over + 1,
        runs: computeOverRuns(filtered, innings, over),
        wickets: overBalls.filter((b) => b.wicket).length,
      };
    })
    .sort((a, b) => b.runs - a.runs || a.over - b.over)
    .slice(0, 2);

  return {
    matchId,
    cycle,
    innings,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    total: inn.total,
    wickets: inn.wickets,
    overs: inn.overs,
    runRate: inn.runRate,
    target: inn.target,
    targetReached: inn.target !== null && inn.total >= inn.target,
    extras: inn.extras,
    topScorers,
    bestBowlers,
    bigOvers,
  };
}

export function templateInningsSummary(facts: InningsFacts): SummaryContent {
  const targetNote =
    facts.target === null
      ? ''
      : facts.targetReached
        ? ` to chase down target ${facts.target}`
        : ` against target ${facts.target}`;

  const summary = `Match ${facts.cycle}, Innings ${facts.innings}: ${facts.battingTeam} finished on ${facts.total}/${facts.wickets} in ${facts.overs} overs (RR ${facts.runRate.toFixed(2)})${targetNote}.`;

  let batHighlight: string;
  if (facts.topScorers.length === 0) {
    batHighlight = `Extras totaled ${facts.extras.total} (${facts.extras.wides} wides, ${facts.extras.noballs} no-balls).`;
  } else if (facts.topScorers.length === 1) {
    const s = facts.topScorers[0];
    batHighlight = `Top scorer: ${s.player} with ${s.runs} runs off ${s.balls} balls (${s.fours} fours, ${s.sixes} sixes).`;
  } else {
    batHighlight = `Tied top scorers: ${listNames(facts.topScorers.map((s) => s.player))} with ${facts.topScorers[0].runs} runs each.`;
  }

  let bowlHighlight: string;
  if (facts.bestBowlers.length === 0) {
    bowlHighlight = `${facts.bowlingTeam} conceded ${facts.total} runs with ${facts.wickets} wickets fallen.`;
  } else if (facts.bestBowlers.length === 1) {
    const bw = facts.bestBowlers[0];
    bowlHighlight = `Best bowler: ${bw.player} with ${bw.wickets}/${bw.runs} in ${bw.overs} overs (economy ${bw.economy.toFixed(2)}).`;
  } else {
    const bw = facts.bestBowlers[0];
    bowlHighlight = `Tied best bowlers: ${listNames(facts.bestBowlers.map((b) => b.player))} with ${bw.wickets}/${bw.runs} each.`;
  }

  let overHighlight: string;
  if (facts.bigOvers.length === 0) {
    overHighlight = `Total extras: ${facts.extras.total} (${facts.extras.wides} wides, ${facts.extras.noballs} no-balls).`;
  } else {
    const big = facts.bigOvers[0];
    overHighlight = `Biggest over: Over ${big.displayOver} produced ${big.runs} ${big.runs === 1 ? 'run' : 'runs'} and ${big.wickets} ${big.wickets === 1 ? 'wicket' : 'wickets'}.`;
  }

  return {
    summary,
    highlights: [batHighlight, bowlHighlight, overHighlight],
  };
}

function allowedNumbersForFacts(facts: InningsFacts): Set<string> {
  const nums = new Set<string>();
  const add = (n: number | null | undefined) => {
    if (typeof n !== 'number' || !Number.isFinite(n)) return;
    nums.add(String(n));
    nums.add(n.toFixed(1));
    nums.add(n.toFixed(2));
    nums.add(String(Number(n.toFixed(2))));
  };

  add(facts.cycle);
  add(facts.innings);
  add(facts.total);
  add(facts.wickets);
  add(facts.runRate);
  add(facts.target);
  nums.add(facts.overs);
  const [ovWhole, ovBall] = facts.overs.split('.');
  if (ovWhole !== undefined) add(Number(ovWhole));
  if (ovBall !== undefined) add(Number(ovBall));

  add(facts.extras.total);
  add(facts.extras.wides);
  add(facts.extras.noballs);

  for (const s of facts.topScorers) {
    add(s.runs);
    add(s.balls);
    add(s.fours);
    add(s.sixes);
  }
  for (const bw of facts.bestBowlers) {
    add(bw.wickets);
    add(bw.runs);
    add(bw.economy);
    nums.add(bw.overs);
    const [bOv, bBall] = bw.overs.split('.');
    if (bOv !== undefined) add(Number(bOv));
    if (bBall !== undefined) add(Number(bBall));
  }
  for (const o of facts.bigOvers) {
    add(o.over);
    add(o.displayOver);
    add(o.runs);
    add(o.wickets);
  }

  return nums;
}

/**
 * Verifies every number and player name in an AI innings summary against
 * the code-computed InningsFacts, and enforces exactly 3 highlights.
 */
export function factCheckInningsSummary(
  content: SummaryContent,
  facts: InningsFacts,
): { ok: boolean; reason?: string } {
  if (!content.summary.trim() || content.summary.length > 280) {
    return { ok: false, reason: 'invalid summary length' };
  }
  if (!Array.isArray(content.highlights) || content.highlights.length !== 3) {
    return { ok: false, reason: 'must have exactly 3 highlights' };
  }
  for (const h of content.highlights) {
    if (!h.trim() || h.length > 180) {
      return { ok: false, reason: 'invalid highlight length' };
    }
  }

  const combined = [content.summary, ...content.highlights].join(' ');
  const allowedNums = allowedNumbersForFacts(facts);
  const foundNums = combined.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const token of foundNums) {
    const normalized = String(Number(token));
    if (!allowedNums.has(token) && !allowedNums.has(normalized)) {
      return { ok: false, reason: `unexpected number: ${token}` };
    }
  }

  const allowedPlayers = new Set(
    [
      ...facts.topScorers.map((s) => s.player),
      ...facts.bestBowlers.map((b) => b.player),
    ].map((n) => n.toLowerCase()),
  );
  const lower = combined.toLowerCase();
  for (const player of ALL_PLAYERS) {
    if (lower.includes(player.toLowerCase()) && !allowedPlayers.has(player.toLowerCase())) {
      return { ok: false, reason: `unexpected player: ${player}` };
    }
  }

  return { ok: true };
}

const SUMMARY_SYSTEM_PROMPT = [
  'You are a concise cricket analyst summarizing one completed T20 innings.',
  'Use ONLY the exact facts, teams, player names, and numbers in the JSON input.',
  'Do NOT calculate new numbers, invent players, or add facts not in the JSON.',
  'Return ONLY a valid JSON object with a short "summary" string (1-2 sentences, max 240 chars) and "highlights" containing EXACTLY 3 short bullet strings: (1) top scorer(s), (2) best bowler(s), (3) biggest over.',
  'Format: {"summary":"...","highlights":["...","...","..."]}.',
].join(' ');

export function createInningsSummaryGenerator(options: {
  groqApiKey?: string;
  geminiApiKey?: string;
  provider?: string;
  groqModel?: string;
  geminiModel?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  budget?: AiBudget;
}): SummaryGeneratorFn {
  const timeoutMs = options.timeoutMs ?? SUMMARY_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;
  const budget = options.budget ?? sharedAiBudget;

  const pickProvider = (): 'groq' | 'gemini' | null => {
    const requested = options.provider?.trim().toLowerCase();
    if (requested === 'groq') return options.groqApiKey?.trim() ? 'groq' : null;
    if (requested === 'gemini') return options.geminiApiKey?.trim() ? 'gemini' : null;
    if (options.groqApiKey?.trim()) return 'groq';
    if (options.geminiApiKey?.trim()) return 'gemini';
    return null;
  };

  return async (facts: InningsFacts) => {
    const fallback = (reason: string, detail?: string) => {
      logTemplateFallback('summary', reason, { detail });
      return { ...templateInningsSummary(facts), source: 'template' as const };
    };

    const provider = pickProvider();
    if (!provider) {
      return fallback('no_provider_configured');
    }
    const lowPriority = budget.checkLowPriority(provider);
    if (!lowPriority.allowed) {
      return fallback(lowPriority.reason);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = performance.now();
    const payload = JSON.stringify(facts);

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
            max_completion_tokens: isReasoningModel ? 512 : 220,
            ...(isReasoningModel ? { reasoning_effort: 'low' } : {}),
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
              { role: 'user', content: payload },
            ],
          }),
          signal: controller.signal,
        });
        budget.observeResponse(provider, res.status, res.headers);
        if (!res.ok) {
          const code = await readAiErrorCode(res);
          logAiFailure('summary', provider, {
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
        rawText = data.choices?.[0]?.message?.content ?? '';
      } else {
        const model = options.geminiModel?.trim() || 'gemini-2.0-flash';
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(options.geminiApiKey!.trim())}`;
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SUMMARY_SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: payload }] }],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 256,
              responseMimeType: 'application/json',
            },
          }),
          signal: controller.signal,
        });
        budget.observeResponse(provider, res.status, res.headers);
        budget.observeResponse(provider, res.status, res.headers);
        if (!res.ok) {
          const code = await readAiErrorCode(res);
          logAiFailure('summary', provider, {
            status: res.status,
            code,
            elapsedMs: performance.now() - startedAt,
          });
          return fallback(`http_${res.status}`, code);
        }
        const data = (await res.json()) as {
          candidates?: { content?: { parts?: { text?: string }[] } }[];
        };
        rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      }

      const parsed = aiSummarySchema.safeParse(JSON.parse(rawText));
      if (!parsed.success) {
        logAiFailure('summary', provider, {
          status: 200,
          code: 'invalid_schema',
          elapsedMs: performance.now() - startedAt,
        });
        return fallback('invalid_schema');
      }

      const candidate: SummaryContent = {
        summary: parsed.data.summary,
        highlights: [
          parsed.data.highlights[0],
          parsed.data.highlights[1],
          parsed.data.highlights[2],
        ],
      };

      const check = factCheckInningsSummary(candidate, facts);
      if (!check.ok) {
        logAiFailure('summary', provider, {
          status: 200,
          code: 'fact_check_failed',
          elapsedMs: performance.now() - startedAt,
        });
        return fallback('fact_check_failed', check.reason);
      }

      return { ...candidate, source: 'ai' as const };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const code = isAbort
        ? 'timeout'
        : err instanceof SyntaxError
          ? 'invalid_json'
          : 'request_error';
      logAiFailure('summary', provider, {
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

export function mapSummaryRow(row: any): SummaryMessage {
  const highlightsRaw = Array.isArray(row.highlights) ? row.highlights : [];
  const createdAt =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : String(row.created_at ?? new Date().toISOString());
  return {
    type: 'summary',
    matchId: String(row.match_id),
    cycle: Number(row.cycle),
    innings: Number(row.innings) === 2 ? 2 : 1,
    battingTeam: String(row.batting_team),
    bowlingTeam: String(row.bowling_team),
    summary: String(row.summary),
    highlights: [
      String(highlightsRaw[0] ?? ''),
      String(highlightsRaw[1] ?? ''),
      String(highlightsRaw[2] ?? ''),
    ],
    source: row.source === 'ai' ? 'ai' : 'template',
    createdAt,
  };
}

export async function summaryExists(
  client: DbClientLike,
  matchId: string,
  cycle: number,
  innings: 1 | 2,
): Promise<boolean> {
  const res = await client.query(
    'SELECT 1 FROM innings_summaries WHERE match_id = $1 AND cycle = $2 AND innings = $3 LIMIT 1',
    [matchId, cycle, innings],
  );
  return res.rows.length > 0;
}

export async function saveInningsSummary(
  client: DbClientLike,
  msg: Omit<SummaryMessage, 'type' | 'createdAt'>,
): Promise<SummaryMessage | null> {
  const res = await client.query(
    `INSERT INTO innings_summaries (match_id, cycle, innings, batting_team, bowling_team, summary, highlights, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
     ON CONFLICT (match_id, cycle, innings) DO NOTHING
     RETURNING match_id, cycle, innings, batting_team, bowling_team, summary, highlights, source, created_at`,
    [
      msg.matchId,
      msg.cycle,
      msg.innings,
      msg.battingTeam,
      msg.bowlingTeam,
      msg.summary,
      JSON.stringify(msg.highlights),
      msg.source,
    ],
  );
  if (res.rows.length === 0) return null;
  return mapSummaryRow(res.rows[0]);
}

export async function loadSummaries(
  client: DbClientLike,
  matchId: string,
  limit = SUMMARY_HISTORY_LIMIT,
): Promise<SummaryMessage[]> {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 50);
  const res = await client.query(
    `SELECT match_id, cycle, innings, batting_team, bowling_team, summary, highlights, source, created_at
     FROM innings_summaries
     WHERE match_id = $1
     ORDER BY cycle DESC, innings DESC
     LIMIT $2`,
    [matchId, safeLimit],
  );
  return res.rows.map(mapSummaryRow);
}
