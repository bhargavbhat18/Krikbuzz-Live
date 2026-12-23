import { sendNotification, setVapidDetails } from 'web-push';
import { z } from 'zod';
import type { Ball } from './cricket.ts';
import type { DbClientLike } from './simulator.ts';

export type StoredPushSubscription = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type PushPayload = {
  title: string;
  body: string;
  matchId: string;
  seq: number;
  url: string;
};

export type PushSenderFn = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<void>;

export type PushNotifier = {
  enabled: boolean;
  publicKey: string | null;
  notifyWicket: (matchId: string, ball: Ball) => Promise<{ sent: number; removed: number }>;
};

export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .url('Invalid push endpoint URL')
    .max(2048)
    .refine(
      (u) => u.startsWith('https://') || u.startsWith('http://localhost') || u.startsWith('http://127.0.0.1'),
      'Push endpoint must use HTTPS',
    ),
  keys: z.object({
    p256dh: z.string().trim().min(10).max(512),
    auth: z.string().trim().min(8).max(512),
  }),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().trim().url('Invalid push endpoint URL').max(2048),
});

export function buildWicketPushPayload(matchId: string, ball: Ball): PushPayload {
  const outName = ball.playerOut ?? ball.striker;
  const how = ball.dismissalType ?? 'out';
  return {
    title: `WICKET! ${ball.battingTeam} ${ball.runs}/${ball.wickets}`,
    body: `${outName} (${how}) b ${ball.bowler} at ${ball.over}.${ball.ball}`,
    matchId,
    seq: ball.seq,
    url: '/',
  };
}

export async function savePushSubscription(
  client: DbClientLike,
  matchId: string,
  userId: number | null,
  sub: StoredPushSubscription,
): Promise<void> {
  await client.query(
    `INSERT INTO push_subscriptions (match_id, user_id, endpoint, p256dh, auth)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (endpoint) DO UPDATE
       SET match_id = EXCLUDED.match_id,
           user_id = COALESCE(EXCLUDED.user_id, push_subscriptions.user_id),
           p256dh = EXCLUDED.p256dh,
           auth = EXCLUDED.auth`,
    [matchId, userId, sub.endpoint, sub.p256dh, sub.auth],
  );
}

export async function deletePushSubscription(
  client: DbClientLike,
  endpoint: string,
): Promise<void> {
  await client.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

export async function loadPushSubscriptions(
  client: DbClientLike,
  matchId: string,
): Promise<StoredPushSubscription[]> {
  const res = await client.query(
    'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1',
    [matchId],
  );
  return res.rows.map((r) => ({
    endpoint: String(r.endpoint),
    p256dh: String(r.p256dh),
    auth: String(r.auth),
  }));
}

function isExpiredSubscriptionError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const statusCode = (err as { statusCode?: unknown }).statusCode;
  return statusCode === 404 || statusCode === 410;
}

export function createPushNotifier(options: {
  db: DbClientLike;
  publicKey?: string;
  privateKey?: string;
  subject?: string;
  sendFn?: PushSenderFn;
}): PushNotifier {
  const publicKey = options.publicKey?.trim() || null;
  const privateKey = options.privateKey?.trim() || null;
  const subject = options.subject?.trim() || 'mailto:admin@krikbuzz.local';

  let sendFn: PushSenderFn | null = options.sendFn ?? null;
  if (!sendFn && publicKey && privateKey) {
    setVapidDetails(subject, publicKey, privateKey);
    sendFn = async (sub, payload) => {
      await sendNotification(sub, payload, { TTL: 60 });
    };
  }

  const enabled = Boolean(publicKey && sendFn);

  return {
    enabled,
    publicKey: enabled ? publicKey : null,
    async notifyWicket(matchId: string, ball: Ball) {
      if (!enabled || !sendFn || !ball.wicket) {
        return { sent: 0, removed: 0 };
      }

      const subscriptions = await loadPushSubscriptions(options.db, matchId);
      if (subscriptions.length === 0) {
        return { sent: 0, removed: 0 };
      }

      const payload = JSON.stringify(buildWicketPushPayload(matchId, ball));
      let sent = 0;
      let removed = 0;

      await Promise.allSettled(
        subscriptions.map(async (sub) => {
          try {
            await sendFn!(
              { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
              payload,
            );
            sent += 1;
          } catch (err) {
            if (isExpiredSubscriptionError(err)) {
              try {
                await deletePushSubscription(options.db, sub.endpoint);
                removed += 1;
              } catch {
                // Ignore cleanup failure; never block live feed.
              }
            }
          }
        }),
      );

      return { sent, removed };
    },
  };
}
