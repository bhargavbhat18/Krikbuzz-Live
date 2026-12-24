export type AiProviderName = 'groq' | 'gemini';

export type LowPriorityDecision =
  | { allowed: true; reason: 'ok' }
  | {
      allowed: false;
      reason: 'cooldown_active' | 'request_reserve_reached' | 'token_reserve_reached';
    };

export type AiTokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  calls: number;
};

type ProviderState = {
  limitRequests: number | null;
  remainingRequests: number | null;
  resetAtMs: number;
  limitTokens: number | null;
  remainingTokens: number | null;
  tokenResetAtMs: number;
  cooldownUntilMs: number;
  usage: AiTokenUsage;
};

export type AiBudgetOptions = {
  reserveRatio?: number;
  defaultReserveMin?: number;
  nowFn?: () => number;
};

export type AiBudget = {
  observeResponse: (provider: AiProviderName, status: number, headers: Headers) => void;
  recordUsage: (
    provider: AiProviderName,
    usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined,
  ) => void;
  checkLowPriority: (provider: AiProviderName) => LowPriorityDecision;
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

function emptyState(): ProviderState {
  return {
    limitRequests: null,
    remainingRequests: null,
    resetAtMs: 0,
    limitTokens: null,
    remainingTokens: null,
    tokenResetAtMs: 0,
    cooldownUntilMs: 0,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0 },
  };
}

/**
 * Adaptive plan-agnostic AI budget tracker.
 * Never hardcodes free-tier caps: reserves a percentage of whatever
 * x-ratelimit-limit-requests and x-ratelimit-limit-tokens headers the provider
 * reports (25% default) so Ask and chat moderation always keep headroom.
 */
export function createAiBudget(options: AiBudgetOptions = {}): AiBudget {
  const reserveRatio = options.reserveRatio ?? 0.25;
  const defaultReserveMin = options.defaultReserveMin ?? 5;
  const nowFn = options.nowFn ?? Date.now;

  const states: Record<AiProviderName, ProviderState> = {
    groq: emptyState(),
    gemini: emptyState(),
  };

  const checkLowPriority = (provider: AiProviderName): LowPriorityDecision => {
    const now = nowFn();
    const s = states[provider];
    if (now < s.cooldownUntilMs) {
      return { allowed: false, reason: 'cooldown_active' };
    }

    if (
      s.limitRequests !== null &&
      s.remainingRequests !== null &&
      (s.resetAtMs === 0 || now < s.resetAtMs)
    ) {
      const reqReserve = Math.max(defaultReserveMin, Math.floor(s.limitRequests * reserveRatio));
      if (s.remainingRequests <= reqReserve) {
        return { allowed: false, reason: 'request_reserve_reached' };
      }
    }

    if (
      s.limitTokens !== null &&
      s.remainingTokens !== null &&
      (s.tokenResetAtMs === 0 || now < s.tokenResetAtMs)
    ) {
      const tokReserve = Math.max(250, Math.floor(s.limitTokens * reserveRatio));
      if (s.remainingTokens <= tokReserve) {
        return { allowed: false, reason: 'token_reserve_reached' };
      }
    }

    return { allowed: true, reason: 'ok' };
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

      const rawTokLimit = headers.get('x-ratelimit-limit-tokens');
      if (rawTokLimit !== null && /^\d+$/.test(rawTokLimit.trim())) {
        s.limitTokens = Number(rawTokLimit.trim());
      }
      const rawTokRem = headers.get('x-ratelimit-remaining-tokens');
      if (rawTokRem !== null && /^\d+$/.test(rawTokRem.trim())) {
        s.remainingTokens = Number(rawTokRem.trim());
      }
      const tokResetMs = parseDurationMs(headers.get('x-ratelimit-reset-tokens'));
      if (tokResetMs !== null && tokResetMs > 0) {
        s.tokenResetAtMs = now + tokResetMs;
      }

      if (status === 429) {
        const retryMs = parseDurationMs(headers.get('retry-after')) ?? 15_000;
        const clamped = Math.min(MAX_COOLDOWN_MS, Math.max(2_000, retryMs));
        s.cooldownUntilMs = Math.max(s.cooldownUntilMs, now + clamped);
        if (s.remainingRequests === null) s.remainingRequests = 0;
      }
    },

    recordUsage(provider, usage) {
      if (!usage) return;
      const u = states[provider].usage;
      const p = Number(usage.prompt_tokens) || 0;
      const c = Number(usage.completion_tokens) || 0;
      const t = Number(usage.total_tokens) || p + c;
      u.promptTokens += p;
      u.completionTokens += c;
      u.totalTokens += t;
      u.calls += 1;
    },

    checkLowPriority,

    canUseLowPriority(provider) {
      return checkLowPriority(provider).allowed;
    },

    canUseHighPriority(provider) {
      const now = nowFn();
      return now >= states[provider].cooldownUntilMs;
    },

    getCooldownRemainingMs(provider) {
      return Math.max(0, states[provider].cooldownUntilMs - nowFn());
    },

    getState(provider) {
      const s = states[provider];
      return { ...s, usage: { ...s.usage } };
    },
  };
}

export const sharedAiBudget = createAiBudget();
