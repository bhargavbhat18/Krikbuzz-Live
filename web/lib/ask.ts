import { getApiUrl } from './config.ts';
import type { CommentaryMessage } from './types.ts';

export class AskRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'AskRequestError';
  }
}

export async function fetchCommentary(matchId: string, since = 0): Promise<CommentaryMessage[]> {
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/commentary?since=${Math.max(0, Math.floor(since))}`,
  );
  if (!res.ok) {
    throw new Error(`Could not load commentary (${res.status})`);
  }
  const data = (await res.json()) as { commentary?: CommentaryMessage[] };
  return Array.isArray(data.commentary) ? data.commentary : [];
}

export async function askMatchQuestion(
  matchId: string,
  token: string,
  question: string,
): Promise<string> {
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/ask`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ question }),
    },
  );
  if (!res.ok) {
    let message = `Could not answer question (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (typeof data.error === 'string' && data.error.length > 0) {
        message = data.error;
      }
    } catch {
      // Keep fallback message.
    }
    throw new AskRequestError(message, res.status);
  }
  const data = (await res.json()) as { answer: string };
  return data.answer;
}
