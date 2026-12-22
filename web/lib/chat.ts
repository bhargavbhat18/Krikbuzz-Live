import { getApiUrl } from './config.ts';
import type { ChatMessage } from './types.ts';

export const CHAT_MAX_LENGTH = 300;
export const CHAT_HISTORY_LIMIT = 50;

export class ChatRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ChatRequestError';
  }
}

export function mergeChatMessages(
  existing: readonly ChatMessage[],
  incoming: readonly ChatMessage[],
  maxMessages = CHAT_HISTORY_LIMIT,
): ChatMessage[] {
  const byId = new Map<number, ChatMessage>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) {
    if (m && m.type === 'chat' && typeof m.id === 'number') {
      byId.set(m.id, m);
    }
  }
  const merged = [...byId.values()].sort((a, b) => a.id - b.id);
  return merged.length > maxMessages ? merged.slice(merged.length - maxMessages) : merged;
}

export async function fetchChatMessages(matchId: string): Promise<ChatMessage[]> {
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/chat?limit=${CHAT_HISTORY_LIMIT}`,
  );
  if (!res.ok) {
    throw new ChatRequestError(`Could not load chat messages (${res.status})`, res.status);
  }
  const data = (await res.json()) as { messages?: ChatMessage[] };
  return Array.isArray(data.messages) ? data.messages : [];
}

export async function postChatMessage(
  matchId: string,
  token: string,
  text: string,
): Promise<ChatMessage> {
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/chat`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ text }),
    },
  );
  if (!res.ok) {
    let message = `Could not send message (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (typeof data.error === 'string' && data.error.length > 0) {
        message = data.error;
      }
    } catch {
      // Keep fallback message.
    }
    throw new ChatRequestError(message, res.status);
  }
  const data = (await res.json()) as { message: ChatMessage };
  return data.message;
}
