import type { MatchScorecard } from './types.ts';

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

export type CachedScorecard = {
  scorecard: MatchScorecard;
  savedAt: number;
};

export function scorecardStorageKey(matchId: string): string {
  return `krikbuzz_last_scorecard_${matchId}`;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors.
  }
  return null;
}

export function saveScorecardSnapshot(
  matchId: string,
  scorecard: MatchScorecard,
  storage: StorageLike | null = getDefaultStorage(),
  now: number = Date.now(),
): number {
  if (!storage) return now;
  const payload: CachedScorecard = {
    scorecard,
    savedAt: now,
  };
  try {
    storage.setItem(scorecardStorageKey(matchId), JSON.stringify(payload));
  } catch {
    // Ignore quota or private-mode errors.
  }
  return now;
}

export function loadScorecardSnapshot(
  matchId: string,
  storage: StorageLike | null = getDefaultStorage(),
): CachedScorecard | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(scorecardStorageKey(matchId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedScorecard>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.scorecard ||
      typeof parsed.scorecard !== 'object' ||
      typeof parsed.savedAt !== 'number' ||
      !Number.isFinite(parsed.savedAt)
    ) {
      return null;
    }
    return {
      scorecard: parsed.scorecard as MatchScorecard,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function formatLastUpdated(savedAt: number): string {
  try {
    return new Date(savedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}
