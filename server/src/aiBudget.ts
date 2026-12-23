export type AiProviderName = 'groq' | 'gemini';

type ProviderState = {
  limitRequests: number | null;
  remainingRequests: number | null;
  resetAtMs: number;
  cooldownUntilMs: number;
};

export type AiBudgetOptions = {
  reserveRatio?: number;
  defaultReserveMin?: number;
  nowFn?: () => number;
};

export type AiBudget = {
  observeResponse: (provider: AiProviderName, status: number, headers: Headers) => void;
  canUseLowPriority: (provider: AiProviderName) => boolean;
  canUseHighPriority: (provider: AiProviderName) => boolean;
  getCooldownRemainingMs: (provider: AiProviderName) => number;
  getState: (provider: AiProviderName) => Readonly<ProviderState>;
};

export function parseDurationMs(value: string | null): number | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;

  // Plain numeric seconds (e.g. Retry-After: 864)
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.max(0, Math.round(Number(raw) * 1000));
  }

  // Compound durations like "24h0m0s", "14m24.5s", "300ms"
  const pattern = /(\d+(?:\.\d+)?)(ms|h|m|s)/gi;
  let total = 0;
  let matched = false;
  for (const m of raw.matchAll(pattern)) {
    matched = true;
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === 'h') total += n * 3_600_000;
    else if (unit === 'm') total += n * 60_000;
    else if (unit === 's') total += n * 1_000;
    else if (unit === 'ms') total += n;
  }
  return matched ? Math.round(total) : null;
}

const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function createAiBudget(options: AiBudgetOptions = {}): AiBudget {
  const reserveRatio = options.reserveRatio ?? 0.4;
  const defaultReserveMin = options.defaultReserveMin ?? 10;
  const nowFn = options.nowFn ?? Date.now;

  const states: Record<AiProviderName, ProviderState> = {
    groq: { limitRequests: null, remainingRequests: null, resetAtMs: 0, cooldownUntilMs: 0 },
    gemini: { limitRequests: null, remainingRequests: null, resetAtMs: 0, cooldownUntilMs: 0 },
  };

  return {
    observeResponse(provider, status, headers) {
      const now = nowFn();
      const s = states[provider];

      const rawLimit = headers.get('x-ratelimit-limit-requests');
      if (rawLimit !== null && /^\d+$/.test(rawLimit.trim())) {
        s.limitRequests = Number(rawLimit.trim());
      }

      const rawRem = headers.get('x-ratelimit-remaining-requests');
      if (rawRem !== null && /^\d+$/.test(rawRem.trim())) {
        s.remainingRequests = Number(rawRem.trim());
      }

      const resetMs = parseDurationMs(headers.get('x-ratelimit-reset-requests'));
      if (resetMs !== null && resetMs > 0) {
        s.resetAtMs = now + resetMs;
      }

      if (status === 429) {
        const retryMs = parseDurationMs(headers.get('retry-after')) ?? 60_000;
        const clamped = Math.min(MAX_COOLDOWN_MS, Math.max(5_000, retryMs));
        s.cooldownUntilMs = Math.max(s.cooldownUntilMs, now + clamped);
        if (s.remainingRequests === null) s.remainingRequests = 0;
      }
    },

    canUseLowPriority(provider) {
      const now = nowFn();
      const s = states[provider];
      if (now < s.cooldownUntilMs) return false;

      if (s.remainingRequests !== null && (s.resetAtMs === 0 || now < s.resetAtMs)) {
        const reserve =
          s.limitRequests !== null
            ? Math.max(defaultReserveMin, Math.floor(s.limitRequests * reserveRatio))
            : 40;
        if (s.remainingRequests <= reserve) {
          return false;
        }
      }
      return true;
    },

    canUseHighPriority(provider) {
      const now = nowFn();
      return now >= states[provider].cooldownUntilMs;
    },

    getCooldownRemainingMs(provider) {
      return Math.max(0, states[provider].cooldownUntilMs - nowFn());
    },

    getState(provider) {
      return { ...states[provider] };
    },
  };
}

export const sharedAiBudget = createAiBudget();
