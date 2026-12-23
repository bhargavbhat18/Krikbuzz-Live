import { getApiUrl } from './config.ts';
import type { SummaryMessage } from './types.ts';

export function mergeSummaries(
  existing: readonly SummaryMessage[],
  incoming: readonly SummaryMessage[],
  maxItems = 20,
): SummaryMessage[] {
  const byKey = new Map<string, SummaryMessage>();
  for (const s of existing) {
    byKey.set(`${s.cycle}:${s.innings}`, s);
  }
  for (const s of incoming) {
    if (s && s.type === 'summary' && typeof s.cycle === 'number' && typeof s.innings === 'number') {
      byKey.set(`${s.cycle}:${s.innings}`, s);
    }
  }
  const merged = [...byKey.values()].sort(
    (a, b) => b.cycle - a.cycle || b.innings - a.innings,
  );
  return merged.length > maxItems ? merged.slice(0, maxItems) : merged;
}

export async function fetchSummaries(matchId: string, limit = 20): Promise<SummaryMessage[]> {
  const res = await fetch(
    `${getApiUrl()}/api/matches/${encodeURIComponent(matchId)}/summaries?limit=${Math.max(1, Math.min(50, Math.floor(limit)))}`,
  );
  if (!res.ok) {
    throw new Error(`Could not load innings summaries (${res.status})`);
  }
  const data = (await res.json()) as { summaries?: SummaryMessage[] };
  return Array.isArray(data.summaries) ? data.summaries : [];
}
