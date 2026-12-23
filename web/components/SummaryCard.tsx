'use client';

import { useState } from 'react';
import type { SummaryMessage } from '@/lib/types';

type Props = {
  summaries: SummaryMessage[];
};

function SummaryItem({ item }: { item: SummaryMessage }) {
  return (
    <article className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5 text-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-emerald-950">
          Match {item.cycle} &middot; Innings {item.innings} Summary
          <span className="ml-1.5 text-xs font-medium text-emerald-800">
            ({item.battingTeam})
          </span>
        </h3>
        <span className="inline-flex items-center rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-900 ring-1 ring-emerald-200">
          {item.source === 'ai' ? 'AI' : 'Template'}
        </span>
      </div>
      <p className="text-sm leading-relaxed text-slate-900">{item.summary}</p>
      <ul className="list-disc space-y-1 pl-5 text-xs text-slate-800 sm:text-sm">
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
            className="min-h-[36px] rounded-md px-2 text-xs font-semibold text-emerald-900 underline hover:text-emerald-950"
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
