import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import type { ChatMessage } from './chat.ts';
import type { CommentaryMessage } from './commentary.ts';
import type { Ball } from './cricket.ts';
import type { SummaryMessage } from './summary.ts';

export type ClusterEvent =
  | { kind: 'ball'; matchId: string; payload: Ball }
  | { kind: 'chat'; matchId: string; payload: ChatMessage }
  | { kind: 'commentary'; matchId: string; payload: CommentaryMessage }
  | { kind: 'summary'; matchId: string; payload: SummaryMessage };

type ClusterEnvelope = {
  originId: string;
  event: ClusterEvent;
};

export type RateLimitResult = {
  allowed: boolean;
  retryAfterSec: number;
};

export type ClusterAdapter = {
  readonly enabled: boolean;
  readonly leaseTtlMs: number;
  readonly leaseRenewIntervalMs: number;
  publish: (event: ClusterEvent) => Promise<void>;
  subscribe: (handler: (event: ClusterEvent) => void) => Promise<() => void>;
  tryAcquireOrRenewLease: (matchId: string, instanceId: string, ttlMs: number) => Promise<boolean>;
  releaseLease: (matchId: string, instanceId: string) => Promise<void>;
  checkRateLimit: (key: string, max: number, windowMs: number) => Promise<RateLimitResult>;
  close: () => Promise<void>;
};

const EVENTS_CHANNEL = 'krikbuzz:events';

const RENEW_LEASE_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
else
  return 0
end
`;

const RELEASE_LEASE_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
local member = ARGV[4]
redis.call("ZREMRANGEBYSCORE", key, "-inf", now - windowMs)
local count = redis.call("ZCARD", key)
if count >= max then
  local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
  local retryMs = windowMs
  if oldest[2] then
    retryMs = math.max(1, (tonumber(oldest[2]) + windowMs) - now)
  end
  return {0, retryMs}
end
redis.call("ZADD", key, now, member)
redis.call("PEXPIRE", key, windowMs)
return {1, 0}
`;

export function createClusterInstanceId(): string {
  return `${process.pid}-${randomUUID()}`;
}

export async function createRedisCluster(
  redisUrl: string,
  options: {
    leaseTtlMs?: number;
    leaseRenewIntervalMs?: number;
    instanceId?: string;
  } = {},
): Promise<ClusterAdapter> {
  const leaseTtlMs = options.leaseTtlMs ?? 10_000;
  const leaseRenewIntervalMs =
    options.leaseRenewIntervalMs ?? Math.max(1_000, Math.floor(leaseTtlMs / 3));
  const instanceId = options.instanceId ?? createClusterInstanceId();

  const cmd = createClient({ url: redisUrl });
  const sub = cmd.duplicate();

  const safeLogError = (role: string, err: unknown) => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : 'error';
    console.error(`[redis:${role}] code=${code}`);
  };

  cmd.on('error', (err) => safeLogError('cmd', err));
  sub.on('error', (err) => safeLogError('sub', err));

  await Promise.all([cmd.connect(), sub.connect()]);

  const handlers = new Set<(event: ClusterEvent) => void>();
  await sub.subscribe(EVENTS_CHANNEL, (raw) => {
    try {
      const envelope = JSON.parse(raw) as ClusterEnvelope;
      if (!envelope || envelope.originId === instanceId || !envelope.event) return;
      for (const handler of handlers) {
        handler(envelope.event);
      }
    } catch {
      // Ignore malformed pub/sub frames.
    }
  });

  const leaseKey = (matchId: string) => `krikbuzz:sim-leader:${matchId}`;

  return {
    enabled: true,
    leaseTtlMs,
    leaseRenewIntervalMs,
    async publish(event) {
      const envelope: ClusterEnvelope = { originId: instanceId, event };
      await cmd.publish(EVENTS_CHANNEL, JSON.stringify(envelope));
    },
    async subscribe(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    async tryAcquireOrRenewLease(matchId, ownerId, ttlMs) {
      const key = leaseKey(matchId);
      const acquired = await cmd.set(key, ownerId, { NX: true, PX: ttlMs });
      if (acquired === 'OK') return true;
      const renewed = await cmd.eval(RENEW_LEASE_LUA, {
        keys: [key],
        arguments: [ownerId, String(ttlMs)],
      });
      return Number(renewed) === 1;
    },
    async releaseLease(matchId, ownerId) {
      await cmd.eval(RELEASE_LEASE_LUA, {
        keys: [leaseKey(matchId)],
        arguments: [ownerId],
      });
    },
    async checkRateLimit(key, max, windowMs) {
      const now = Date.now();
      const member = `${now}-${randomUUID()}`;
      const raw = (await cmd.eval(SLIDING_WINDOW_LUA, {
        keys: [`krikbuzz:rl:${key}`],
        arguments: [String(now), String(windowMs), String(max), member],
      })) as [number, number];
      const allowed = Number(raw[0]) === 1;
      const retryMs = Number(raw[1]) || 0;
      return {
        allowed,
        retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil(retryMs / 1000)),
      };
    },
    async close() {
      handlers.clear();
      await Promise.allSettled([sub.unsubscribe(EVENTS_CHANNEL)]);
      await Promise.allSettled([sub.quit(), cmd.quit()]);
    },
  };
}

/**
 * In-memory shared hub with the same pub/sub, lease TTL, and sliding-window
 * rate-limit semantics as Redis. Used for local multi-instance tests when no
 * Redis server is available.
 */
export function createInMemoryClusterHub(options: {
  leaseTtlMs?: number;
  leaseRenewIntervalMs?: number;
  now?: () => number;
} = {}) {
  const leaseTtlMs = options.leaseTtlMs ?? 300;
  const leaseRenewIntervalMs =
    options.leaseRenewIntervalMs ?? Math.max(30, Math.floor(leaseTtlMs / 3));
  const now = options.now ?? (() => Date.now());

  const subscribers = new Set<{ originId: string; handler: (event: ClusterEvent) => void }>();
  const leases = new Map<string, { ownerId: string; expiresAt: number }>();
  const rateHits = new Map<string, number[]>();

  function createAdapter(instanceId = createClusterInstanceId()): ClusterAdapter {
    return {
      enabled: true,
      leaseTtlMs,
      leaseRenewIntervalMs,
      async publish(event) {
        for (const sub of subscribers) {
          if (sub.originId !== instanceId) {
            sub.handler(event);
          }
        }
      },
      async subscribe(handler) {
        const entry = { originId: instanceId, handler };
        subscribers.add(entry);
        return () => {
          subscribers.delete(entry);
        };
      },
      async tryAcquireOrRenewLease(matchId, ownerId, ttlMs) {
        const t = now();
        const existing = leases.get(matchId);
        if (!existing || existing.expiresAt <= t || existing.ownerId === ownerId) {
          leases.set(matchId, { ownerId, expiresAt: t + ttlMs });
          return true;
        }
        return false;
      },
      async releaseLease(matchId, ownerId) {
        const existing = leases.get(matchId);
        if (existing && existing.ownerId === ownerId) {
          leases.delete(matchId);
        }
      },
      async checkRateLimit(key, max, windowMs) {
        const t = now();
        const hits = (rateHits.get(key) ?? []).filter((ts) => t - ts < windowMs);
        if (hits.length >= max) {
          rateHits.set(key, hits);
          const retryMs = Math.max(1, windowMs - (t - hits[0]));
          return { allowed: false, retryAfterSec: Math.ceil(retryMs / 1000) };
        }
        hits.push(t);
        rateHits.set(key, hits);
        return { allowed: true, retryAfterSec: 0 };
      },
      async close() {
        for (const entry of subscribers) {
          if (entry.originId === instanceId) subscribers.delete(entry);
        }
      },
    };
  }

  return { createAdapter };
}
