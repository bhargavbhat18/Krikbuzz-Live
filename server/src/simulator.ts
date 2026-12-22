import {
  apply,
  deriveStateFromBalls,
  randomOutcome,
  type Ball,
  type Outcome,
} from './cricket.ts';
import { settleAfterBall } from './predictions.ts';

export type DbClientLike = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }>;
};

export type PoolLike = DbClientLike & {
  connect: () => Promise<DbClientLike & { release: (err?: Error | boolean) => void }>;
};

export async function loadLatestCycleBalls(
  client: DbClientLike,
  matchId: string,
): Promise<{ balls: Partial<Ball>[]; lastSeq: number }> {
  const latestRow = (
    await client.query('SELECT data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1', [
      matchId,
    ])
  ).rows[0]?.data as Partial<Ball> | undefined;

  if (!latestRow) {
    return { balls: [], lastSeq: 0 };
  }

  const latestCycle = typeof latestRow.cycle === 'number' ? latestRow.cycle : 1;
  const cycleBalls = (
    await client.query(
      "SELECT data FROM balls WHERE match_id=$1 AND COALESCE((data->>'cycle')::int, 1)=$2 ORDER BY seq",
      [matchId, latestCycle],
    )
  ).rows.map((r) => r.data as Partial<Ball>);

  const balls = cycleBalls.length > 0 ? cycleBalls : [latestRow];
  const lastSeq = typeof latestRow.seq === 'number' ? latestRow.seq : 0;
  return { balls, lastSeq };
}

export function createSimulator(
  db: PoolLike,
  onBall: (matchId: string, ball: Ball) => void,
  nextOutcome: () => Outcome = randomOutcome,
) {
  // Per-match promise queue guarantees strict DB + broadcast order inside one process.
  const queues = new Map<string, Promise<unknown>>();

  const runExclusive = <T>(matchId: string, task: () => Promise<T>): Promise<T> => {
    const prev = queues.get(matchId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    queues.set(matchId, next);
    const cleanup = () => {
      if (queues.get(matchId) === next) queues.delete(matchId);
    };
    next.then(cleanup, cleanup);
    return next;
  };

  // Shared per-match lock + advisory transaction lock used by both ball simulation
  // and prediction submission so a prediction cannot slip in while the first ball saves.
  const withMatchLock = <T>(
    matchId: string,
    task: (client: DbClientLike) => Promise<T>,
  ): Promise<T> =>
    runExclusive(matchId, async () => {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [matchId]);
        const result = await task(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Keep original error.
        }
        throw err;
      } finally {
        client.release();
      }
    });

  const simulateBall = async (matchId: string): Promise<Ball> => {
    const ball = await withMatchLock(matchId, async (client) => {
      const { balls, lastSeq } = await loadLatestCycleBalls(client, matchId);
      const { state, lastSeq: derivedSeq } = deriveStateFromBalls(balls);
      const seq = Math.max(lastSeq, derivedSeq) + 1;
      const nextBall = apply(state, nextOutcome(), seq);
      await client.query('INSERT INTO balls (match_id, seq, data) VALUES ($1,$2,$3)', [
        matchId,
        nextBall.seq,
        nextBall,
      ]);

      const updatedCycleBalls =
        balls.length > 0 && (balls[0].cycle ?? 1) === nextBall.cycle
          ? [...balls, nextBall]
          : [nextBall];
      await settleAfterBall(client, matchId, updatedCycleBalls, nextBall);

      return nextBall;
    });

    onBall(matchId, ball);
    return ball;
  };

  return { simulateBall, withMatchLock };
}
