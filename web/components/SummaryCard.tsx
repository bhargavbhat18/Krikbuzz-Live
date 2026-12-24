'use client';

import { useState } from 'react';
import type { SummaryMessage } from '@/lib/types';

type Props = {
  summaries: SummaryMessage[];
};

function SummaryItem({ item }: { item: SummaryMessage }) {
  return (
    <article className="glass-card space-y-2 rounded-2xl p-4 text-emerald-50">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-white">
          Match {item.cycle} &middot; Innings {item.innings} Summary
          <span className="ml-1.5 text-xs font-medium text-emerald-200">
            ({item.battingTeam})
          </span>
        </h3>
        <span className="inline-flex items-center rounded-full bg-emerald-400/20 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-100 ring-1 ring-emerald-300/40">
          {item.source === 'ai' ? 'AI' : 'Template'}
        </span>
      </div>
      <p className="text-sm leading-relaxed text-emerald-50">{item.summary}</p>
      <ul className="list-disc space-y-1 pl-5 text-xs text-emerald-100/90 sm:text-sm">
        {item.highlights.map((h, idx) => (
          <li key={idx}>{h}</li>
        ))}
      </ul>
    </article>
  );
}

export function SummaryCard({ summaries }: Props) {
  const [showAll, setShowAll] = useState(false);

  if (summaries.length === 0) return null;

  const latest = summaries[0];
  const earlier = summaries.slice(1);

  return (
    <section aria-label="Innings summaries" className="space-y-2">
      <SummaryItem item={latest} />
      {earlier.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={showAll}
            onClick={() => setShowAll((prev) => !prev)}
            className="glass-btn min-h-[36px] rounded-full px-3 text-xs font-semibold text-emerald-100"
          >
            {showAll
              ? 'Hide earlier summaries'
              : `Show ${earlier.length} earlier innings ${earlier.length === 1 ? 'summary' : 'summaries'}`}
          </button>
          {showAll && earlier.map((item) => <SummaryItem key={`${item.cycle}:${item.innings}`} item={item} />)}
        </div>
      )}
    </section>
  );
}
