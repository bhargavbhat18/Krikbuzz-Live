'use client';

import { formatLastUpdated } from '@/lib/offlineScorecard';
import type { InningsScorecard, MatchScorecard } from '@/lib/types';

type Props = {
  scorecard: MatchScorecard | null;
  loading: boolean;
  error: string | null;
  isOffline?: boolean;
  lastUpdatedAt?: number | null;
  onRetry: () => void;
};

function InningsCard({ inn }: { inn: InningsScorecard }) {
  const battingId = `batting-caption-${inn.innings}`;
  const bowlingId = `bowling-caption-${inn.innings}`;

  return (
    <article className="glass-panel space-y-4 rounded-2xl p-3 text-emerald-50 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/15 pb-2.5">
        <div>
          <h3 className="text-base font-bold text-white">
            {inn.battingTeam}
            <span className="ml-1.5 text-xs font-medium text-emerald-200/80">
              Innings {inn.innings}
            </span>
          </h3>
          {inn.target !== null && (
            <p className="text-xs font-semibold text-amber-200">Target: {inn.target}</p>
          )}
        </div>
        <div className="text-right tabular-nums">
          <p className="text-lg font-extrabold text-white">
            {inn.total}/{inn.wickets}
          </p>
          <p className="text-xs text-emerald-200">
            {inn.overs} ov &middot; RR {inn.runRate.toFixed(2)}
          </p>
        </div>
      </div>

      {/* Batting Table */}
      <div
        role="region"
        aria-labelledby={battingId}
        tabIndex={0}
        className="overflow-x-auto rounded-xl border border-white/15 bg-black/20"
      >
        <table className="w-full min-w-[320px] border-collapse text-left text-xs tabular-nums sm:text-sm">
          <caption
            id={battingId}
            className="border-b border-white/15 bg-white/5 px-2.5 py-1.5 text-left text-xs font-semibold tracking-wider text-emerald-200 uppercase"
          >
            Batting
          </caption>
          <thead className="bg-white/5 text-emerald-200/90">
            <tr>
              <th scope="col" className="sticky left-0 bg-[#05291f] px-2.5 py-2 font-semibold">
                Batter
              </th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">
                R
              </th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">
                B
              </th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">
                4s
              </th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">
                6s
              </th>
              <th scope="col" className="px-2.5 py-2 text-right font-semibold">
                SR
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {inn.batting.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-2.5 py-3 text-center text-emerald-100/75">
                  No player batting stats recorded yet.
                </td>
              </tr>
            ) : (
              inn.batting.map((b) => {
                const isAtCrease = !b.out && (b.player === inn.striker || b.player === inn.nonStriker);
                const isStriker = !b.out && b.player === inn.striker;
                return (
                  <tr key={b.player}>
                    <th
                      scope="row"
                      className="sticky left-0 bg-[#04231b] px-2.5 py-2 text-left font-medium text-white"
                    >
                      <div className="whitespace-nowrap">
                        {b.player}
                        {isStriker && (
                          <span aria-hidden="true" className="ml-0.5 font-bold text-emerald-300">
                            *
                          </span>
                        )}
                        {isStriker && <span className="sr-only"> (on strike)</span>}
                      </div>
                      <div className="text-[11px] font-normal text-emerald-200/75">
                        {b.out ? `out (${b.dismissal ?? 'out'})` : isAtCrease ? 'not out' : 'not out'}
                      </div>
                    </th>
                    <td className="px-2 py-2 text-right font-bold text-white">{b.runs}</td>
                    <td className="px-2 py-2 text-right text-emerald-100">{b.balls}</td>
                    <td className="px-2 py-2 text-right text-emerald-100">{b.fours}</td>
                    <td className="px-2 py-2 text-right text-emerald-100">{b.sixes}</td>
                    <td className="px-2.5 py-2 text-right text-emerald-100">
                      {b.strikeRate.toFixed(1)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Extras & Total summary */}
      <dl className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs tabular-nums sm:text-sm">
        <div>
          <dt className="inline font-semibold text-emerald-200">Extras: </dt>
          <dd className="inline text-white">
            {inn.extras.total}{' '}
            <span className="text-emerald-200/80">
              (wd {inn.extras.wides}, nb {inn.extras.noballs})
            </span>
          </dd>
        </div>
        <div>
          <dt className="inline font-semibold text-emerald-200">Total: </dt>
          <dd className="inline font-bold text-white">
            {inn.total}/{inn.wickets} ({inn.overs})
          </dd>
        </div>
      </dl>

      {/* Bowling Table */}
      <div
        role="region"
        aria-labelledby={bowlingId}
        tabIndex={0}
        className="overflow-x-auto rounded-xl border border-white/15 bg-black/20"
      >
        <table className="w-full min-w-[320px] border-collapse text-left text-xs tabular-nums sm:text-sm">
          <caption
            id={bowlingId}
            className="border-b border-white/15 bg-white/5 px-2.5 py-1.5 text-left text-xs font-semibold tracking-wider text-emerald-200 uppercase"
          >
            Bowling ({inn.bowlingTeam})
          </caption>
          <thead className="bg-white/5 text-emerald-200/90">
            <tr>
              <th scope="col" className="sticky left-0 bg-[#05291f] px-2.5 py-2 font-semibold">
                Bowler
              </th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">
                O
              </th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">
                R
              </th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">
                W
              </th>
              <th scope="col" className="px-2.5 py-2 text-right font-semibold">
                Econ
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {inn.bowling.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-2.5 py-3 text-center text-emerald-100/75">
                  No bowling stats recorded yet.
                </td>
              </tr>
            ) : (
              inn.bowling.map((bw) => (
                <tr key={bw.player}>
                  <th
                    scope="row"
                    className="sticky left-0 whitespace-nowrap bg-[#04231b] px-2.5 py-2 text-left font-medium text-white"
                  >
                    {bw.player}
                  </th>
                  <td className="px-2 py-2 text-right text-emerald-100">{bw.overs}</td>
                  <td className="px-2 py-2 text-right text-emerald-100">{bw.runs}</td>
                  <td className="px-2 py-2 text-right font-bold text-white">{bw.wickets}</td>
                  <td className="px-2.5 py-2 text-right text-emerald-100">
                    {bw.economy.toFixed(2)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </article>
  );
}

export function ScorecardView({
  scorecard,
  loading,
  error,
  isOffline = false,
  lastUpdatedAt = null,
  onRetry,
}: Props) {
  if (loading && !scorecard) {
    return (
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="h-5 w-40 animate-pulse rounded bg-white/15" />
        <div className="h-28 w-full animate-pulse rounded-xl bg-white/10" />
        <div className="h-24 w-full animate-pulse rounded-xl bg-white/10" />
      </div>
    );
  }

  if (error && !scorecard) {
    return (
      <div
        role="alert"
        className="glass-card space-y-3 rounded-2xl border-rose-300/40 p-4 text-sm text-rose-50"
      >
        <p className="font-semibold">Could not load scorecard</p>
        <p className="text-rose-100">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="min-h-[44px] rounded-full bg-rose-500 px-4 text-sm font-bold text-white hover:bg-rose-400"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!scorecard || (scorecard.total === 0 && scorecard.legalBalls === 0 && scorecard.batting.length === 0)) {
    return (
      <div className="glass-panel rounded-2xl p-6 text-center text-sm text-emerald-100/85">
        No deliveries yet for this match cycle. Scorecard will appear after the first ball.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {isOffline && lastUpdatedAt !== null && (
        <div
          role="status"
          className="glass-card flex items-center justify-between gap-2 rounded-2xl border-amber-300/40 px-3.5 py-2.5 text-xs font-medium text-amber-100 sm:text-sm"
        >
          <span>Offline, last updated {formatLastUpdated(lastUpdatedAt)}</span>
          <button
            type="button"
            onClick={onRetry}
            className="glass-btn-primary min-h-[34px] shrink-0 rounded-full px-3 text-xs font-bold"
          >
            Retry
          </button>
        </div>
      )}
      {error && !isOffline && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-2xl border border-amber-300/35 bg-amber-500/20 px-3 py-2 text-xs text-amber-50"
        >
          <span>Scorecard refresh failed: {error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="glass-btn-primary min-h-[36px] shrink-0 rounded-full px-3 font-bold"
          >
            Retry
          </button>
        </div>
      )}
      {[...scorecard.innings].reverse().map((inn) => (
        <InningsCard key={inn.innings} inn={inn} />
      ))}
    </div>
  );
}
