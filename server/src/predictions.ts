import { z } from 'zod';
import { isOver, MAX_OVERS_PER_INNINGS, type Ball, type State } from './cricket.ts';
import type { DbClientLike } from './simulator.ts';

export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];
export type PredictionStatus = 'pending' | 'scored' | 'void';

export type OpenOverTarget = {
  cycle: number;
  innings: 1 | 2;
  over: number; // 0-indexed: over 0 is the 1st over (0.1..0.6), over 19 is the 20th over (19.1..19.6)
};

export type PredictionRecord = {
  id: number;
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  actualRuns: number | null;
  points: number | null;
};

export type LeaderboardEntry = {
  rank: number;
  name: string;
  points: number;
};

export const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0).max(MAX_OVERS_PER_INNINGS - 1),
  bucket: z.enum(PREDICTION_BUCKETS),
});

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predicted: PredictionBucket, actualRuns: number): number {
  const actual = bucketForRuns(actualRuns);
  const diff = Math.abs(PREDICTION_BUCKETS.indexOf(predicted) - PREDICTION_BUCKETS.indexOf(actual));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export function computeOverRuns(
  cycleBalls: readonly Partial<Ball>[],
  innings: number,
  overNum: number,
): number {
  const sorted = [...cycleBalls]
    .filter((b): b is Partial<Ball> & { seq: number } => typeof b?.seq === 'number')
    .sort((a, b) => a.seq - b.seq);

  let prevInningsRuns = 0;
  let total = 0;
  for (const ball of sorted) {
    if (ball.innings !== innings) continue;
    const ballDiff = typeof ball.runs === 'number' ? Math.max(0, ball.runs - prevInningsRuns) : 0;
    if (typeof ball.runs === 'number') {
      prevInningsRuns = ball.runs;
    }
    if (ball.over !== overNum) continue;

    if (typeof ball.runsOffBat === 'number' && typeof ball.extraRuns === 'number') {
      total += ball.runsOffBat + ball.extraRuns;
    } else {
      total += ballDiff;
    }
  }
  return total;
}

/**
 * Returns the single next over open for predictions.
 * Over numbering is 0-indexed (0 = 1st over / 0.1..0.6, ..., 19 = 20th over / 19.1..19.6).
 * An over locks the moment its first delivery (including a wide or no-ball) is bowled.
 */
export function getOpenPredictionTarget(
  state: State,
  cycleBalls: readonly Partial<Ball>[],
): OpenOverTarget {
  const currentCycleBalls = cycleBalls.filter((b) => (b.cycle ?? state.cycle) === state.cycle);

  if (currentCycleBalls.length === 0) {
    return { cycle: state.cycle, innings: state.innings === 2 ? 2 : 1, over: 0 };
  }

  if (isOver(state)) {
    if (state.innings === 1) {
      return { cycle: state.cycle, innings: 2, over: 0 };
    }
    return { cycle: state.cycle + 1, innings: 1, over: 0 };
  }

  const currentOver = Math.floor(state.legalBalls / 6);
  const hasDeliveryInCurrentOver = currentCycleBalls.some(
    (b) => b.innings === state.innings && b.over === currentOver,
  );

  if (!hasDeliveryInCurrentOver) {
    return {
      cycle: state.cycle,
      innings: state.innings === 2 ? 2 : 1,
      over: currentOver,
    };
  }

  const nextOver = currentOver + 1;
  if (nextOver < MAX_OVERS_PER_INNINGS) {
    return {
      cycle: state.cycle,
      innings: state.innings === 2 ? 2 : 1,
      over: nextOver,
    };
  }

  if (state.innings === 1) {
    return { cycle: state.cycle, innings: 2, over: 0 };
  }
  return { cycle: state.cycle + 1, innings: 1, over: 0 };
}

export function checkPredictionAllowed(
  state: State,
  cycleBalls: readonly Partial<Ball>[],
  innings: number,
  overNum: number,
): { ok: true; target: OpenOverTarget } | { ok: false; error: string } {
  const target = getOpenPredictionTarget(state, cycleBalls);
  if (innings === target.innings && overNum === target.over) {
    return { ok: true, target };
  }

  // Distinguish already-locked overs from future/unopened overs.
  const currentCycleBalls = cycleBalls.filter((b) => (b.cycle ?? state.cycle) === state.cycle);
  const hasDelivery = currentCycleBalls.some(
    (b) => b.innings === innings && b.over === overNum,
  );
  if (
    hasDelivery ||
    innings < target.innings && target.cycle === state.cycle ||
    (innings === target.innings && overNum < target.over && target.cycle === state.cycle)
  ) {
    return { ok: false, error: 'Over is locked for predictions' };
  }

  return { ok: false, error: 'Only the next over can be predicted' };
}

export async function settleOverPredictions(
  client: DbClientLike,
  matchId: string,
  cycle: number,
  innings: number,
  overNum: number,
  actualRuns: number,
): Promise<void> {
  const actualBucket = bucketForRuns(actualRuns);
  // Atomic status guard prevents double-scoring even after concurrent runs or restarts.
  await client.query(
    `UPDATE predictions
     SET status = 'scored',
         actual_runs = $5,
         points = CASE
           WHEN bucket = $6 THEN 10
           WHEN (bucket = '0-5' AND $6 = '6-10')
             OR (bucket = '6-10' AND ($6 = '0-5' OR $6 = '11+'))
             OR (bucket = '11+' AND $6 = '6-10') THEN 3
           ELSE 0
         END,
         scored_at = NOW()
     WHERE match_id = $1
       AND cycle = $2
       AND innings = $3
       AND over_num = $4
       AND status = 'pending'`,
    [matchId, cycle, innings, overNum, actualRuns, actualBucket],
  );
}

export async function voidUnstartedOvers(
  client: DbClientLike,
  matchId: string,
  cycle: number,
  innings: number,
  lastPlayedOver: number,
): Promise<void> {
  await client.query(
    `UPDATE predictions
     SET status = 'void',
         actual_runs = NULL,
         points = 0,
         scored_at = NOW()
     WHERE match_id = $1
       AND cycle = $2
       AND innings = $3
       AND over_num > $4
       AND status = 'pending'`,
    [matchId, cycle, innings, lastPlayedOver],
  );
}

export async function settleAfterBall(
  client: DbClientLike,
  matchId: string,
  cycleBalls: readonly Partial<Ball>[],
  ball: Ball,
): Promise<void> {
  const isLegal = (ball.extraType ?? ball.extra ?? null) === null;
  const overCompleted = isLegal && ball.legalBalls % 6 === 0;
  const inningsEnded = isOver(ball);

  if (overCompleted || inningsEnded) {
    const actualRuns = computeOverRuns(cycleBalls, ball.innings, ball.over);
    await settleOverPredictions(client, matchId, ball.cycle, ball.innings, ball.over, actualRuns);
  }

  if (inningsEnded) {
    await voidUnstartedOvers(client, matchId, ball.cycle, ball.innings, ball.over);
  }
}

/**
 * Idempotent catch-up settlement for any pending predictions left behind after a crash/restart.
 */
export async function reconcilePendingPredictions(
  client: DbClientLike,
  matchId: string,
  allBalls: readonly Partial<Ball>[],
): Promise<void> {
  const byCycle = new Map<number, Partial<Ball>[]>();
  for (const ball of allBalls) {
    const cycle = typeof ball.cycle === 'number' ? ball.cycle : 1;
    const list = byCycle.get(cycle) ?? [];
    list.push(ball);
    byCycle.set(cycle, list);
  }

  for (const [cycle, cycleBalls] of byCycle.entries()) {
    const byInnings = new Map<number, Partial<Ball>[]>();
    for (const ball of cycleBalls) {
      if (typeof ball.innings !== 'number') continue;
      const list = byInnings.get(ball.innings) ?? [];
      list.push(ball);
      byInnings.set(ball.innings, list);
    }

    for (const [innings, innBalls] of byInnings.entries()) {
      const sorted = [...innBalls].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      const overs = new Set<number>();
      for (const b of sorted) {
        if (typeof b.over === 'number') overs.add(b.over);
      }

      for (const overNum of overs) {
        const overBalls = sorted.filter((b) => b.over === overNum);
        const completed = overBalls.some(
          (b) =>
            (b.extraType ?? b.extra ?? null) === null &&
            typeof b.legalBalls === 'number' &&
            b.legalBalls % 6 === 0,
        );
        const endedInOver = overBalls.some(
          (b) =>
            typeof b.legalBalls === 'number' &&
            typeof b.wickets === 'number' &&
            typeof b.runs === 'number' &&
            isOver({
              legalBalls: b.legalBalls,
              wickets: b.wickets,
              runs: b.runs,
              target: b.target ?? null,
            }),
        );
        if (completed || endedInOver) {
          const runs = computeOverRuns(cycleBalls, innings, overNum);
          await settleOverPredictions(client, matchId, cycle, innings, overNum, runs);
        }
      }

      const lastBall = sorted[sorted.length - 1];
      if (
        lastBall &&
        typeof lastBall.legalBalls === 'number' &&
        typeof lastBall.wickets === 'number' &&
        typeof lastBall.runs === 'number' &&
        typeof lastBall.over === 'number' &&
        isOver({
          legalBalls: lastBall.legalBalls,
          wickets: lastBall.wickets,
          runs: lastBall.runs,
          target: lastBall.target ?? null,
        })
      ) {
        await voidUnstartedOvers(client, matchId, cycle, innings, lastBall.over);
      }
    }
  }
}

export function mapPredictionRow(row: any): PredictionRecord {
  return {
    id: Number(row.id),
    matchId: String(row.match_id),
    cycle: Number(row.cycle),
    innings: Number(row.innings),
    over: Number(row.over_num),
    bucket: row.bucket as PredictionBucket,
    status: row.status as PredictionStatus,
    actualRuns: row.actual_runs === null || row.actual_runs === undefined ? null : Number(row.actual_runs),
    points: row.points === null || row.points === undefined ? null : Number(row.points),
  };
}

export async function loadUserPredictions(
  client: DbClientLike,
  matchId: string,
  userId: number,
  cycles: readonly number[],
): Promise<PredictionRecord[]> {
  if (cycles.length === 0) return [];
  const uniqueCycles = [...new Set(cycles)];
  const result = await client.query(
    `SELECT id, match_id, cycle, innings, over_num, bucket, status, actual_runs, points
     FROM predictions
     WHERE match_id = $1 AND user_id = $2 AND cycle = ANY($3::int[])
     ORDER BY cycle DESC, innings DESC, over_num DESC`,
    [matchId, userId, uniqueCycles],
  );
  return result.rows.map(mapPredictionRow);
}

export async function loadLeaderboard(
  client: DbClientLike,
  matchId: string,
): Promise<LeaderboardEntry[]> {
  const result = await client.query(
    `SELECT u.name, COALESCE(SUM(p.points), 0)::int AS points
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.status = 'scored'
     GROUP BY u.id, u.name
     ORDER BY points DESC, u.name ASC`,
    [matchId],
  );

  let prevPoints: number | null = null;
  let currentRank = 0;
  return result.rows.map((row, idx) => {
    const points = Number(row.points);
    if (prevPoints === null || points < prevPoints) {
      currentRank = idx + 1;
      prevPoints = points;
    }
    return {
      rank: currentRank,
      name: String(row.name),
      points,
    };
  });
}
