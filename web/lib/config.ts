export function getApiUrl(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
  return raw.replace(/\/+$/, '');
}

export function getWsUrl(): string {
  return process.env.NEXT_PUBLIC_WS_URL ?? 'ws://localhost:4000/ws';
}

export function getMatchId(): string {
  return process.env.NEXT_PUBLIC_MATCH_ID ?? 'demo';
}
