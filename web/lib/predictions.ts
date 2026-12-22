import { getApiUrl } from './config.ts';
import type {
  LeaderboardResponse,
  PredictionBucket,
  PredictionRecord,
  PredictionsResponse,
} from './types.ts';

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'] as const;

export async function fetchPredictions(
  matchId: string,
  token: string | null,
): Promise<PredictionsResponse> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/predictions`,
    { headers },
  );
  if (!res.ok) {
    throw new Error(`Could not load predictions (${res.status})`);
  }
  return (await res.json()) as PredictionsResponse;
}

export async function submitPrediction(
  matchId: string,
  token: string,
  payload: { innings: number; over: number; bucket: PredictionBucket },
): Promise<PredictionRecord> {
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/predictions`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) {
    let message = `Could not submit prediction (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (typeof data.error === 'string' && data.error.length > 0) {
        message = data.error;
      }
    } catch {
      // Keep fallback message.
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const data = (await res.json()) as { prediction: PredictionRecord };
  return data.prediction;
}

export async function fetchLeaderboard(matchId: string): Promise<LeaderboardResponse> {
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
  );
  if (!res.ok) {
    throw new Error(`Could not load leaderboard (${res.status})`);
  }
  return (await res.json()) as LeaderboardResponse;
}
