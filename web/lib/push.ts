import { getApiUrl } from './config.ts';

export function isIosDevice(userAgent: string): boolean {
  return /iPad|iPhone|iPod/i.test(userAgent);
}

export function isStandaloneDisplay(win?: {
  matchMedia?: (query: string) => { matches: boolean };
  navigator?: { standalone?: boolean };
}): boolean {
  if (!win) return false;
  if (win.navigator?.standalone === true) return true;
  return Boolean(win.matchMedia?.('(display-mode: standalone)').matches);
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

export async function fetchPushPublicKey(): Promise<{
  enabled: boolean;
  publicKey: string | null;
}> {
  const res = await fetch(`${getApiUrl()}/api/push/public-key`);
  if (!res.ok) return { enabled: false, publicKey: null };
  return (await res.json()) as { enabled: boolean; publicKey: string | null };
}

export async function saveSubscriptionToServer(
  matchId: string,
  subscription: PushSubscription,
  token: string | null,
): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/push/subscribe`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(subscription.toJSON()),
    },
  );
  if (!res.ok) {
    throw new Error(`Could not enable wicket alerts (${res.status})`);
  }
}

export async function removeSubscriptionFromServer(
  matchId: string,
  endpoint: string,
): Promise<void> {
  await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/push/subscribe`,
    {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint }),
    },
  );
}
