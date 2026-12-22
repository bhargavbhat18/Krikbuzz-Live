'use client';

import type { InningsScorecard, MatchScorecard } from '@/lib/types';

type Props = {
  scorecard: MatchScorecard | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
};

function InningsCard({ inn }: { inn: InningsScorecard }) {
  const battingId = `batting-caption-${inn.innings}`;
  const bowlingId = `bowling-caption-${inn.innings}`;

  return (
    <article className="space-y-4 rounded-xl border border-slate-200 bg-white p-3 shadow-xs sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-2.5">
        <div>
          <h3 className="text-base font-bold text-slate-900">
            {inn.battingTeam}
            <span className="ml-1.5 text-xs font-medium text-slate-500">
              Innings {inn.innings}
            </span>
          </h3>
          {inn.target !== null && (
            <p className="text-xs font-medium text-emerald-800">Target: {inn.target}</p>
          )}
        </div>
        <div className="text-right tabular-nums">
          <p className="text-lg font-extrabold text-slate-900">
            {inn.total}/{inn.wickets}
          </p>
          <p className="text-xs text-slate-600">
            {inn.overs} ov &middot; RR {inn.runRate.toFixed(2)}
          </p>
        </div>
      </div>

      {/* Batting Table */}
      <div
        role="region"
        aria-labelledby={battingId}
        tabIndex={0}
        className="overflow-x-auto rounded-lg border border-slate-200"
      >
        <table className="w-full min-w-[320px] border-collapse text-left text-xs tabular-nums sm:text-sm">
          <caption
            id={battingId}
            className="border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left text-xs font-semibold tracking-wide text-slate-700 uppercase"
          >
            Batting
          </caption>
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th scope="col" className="sticky left-0 bg-slate-50 px-2.5 py-2 font-semibold">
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
          <tbody className="divide-y divide-slate-100">
            {inn.batting.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-2.5 py-3 text-center text-slate-500">
                  No player batting stats recorded yet.
                </td>
              </tr>
            ) : (
              inn.batting.map((b) => {
                const isAtCrease = !b.out && (b.player === inn.striker || b.player === inn.nonStriker);
                const isStriker = !b.out && b.player === inn.striker;
                return (
                  <tr key={b.player} className="bg-white">
                    <th
                      scope="row"
                      className="sticky left-0 bg-white px-2.5 py-2 text-left font-medium text-slate-900"
                    >
                      <div className="whitespace-nowrap">
                        {b.player}
                        {isStriker && (
                          <span aria-hidden="true" className="ml-0.5 font-bold text-emerald-700">
                            *
                          </span>
                        )}
                        {isStriker && <span className="sr-only"> (on strike)</span>}
                      </div>
                      <div className="text-[11px] font-normal text-slate-500">
                        {b.out ? `out (${b.dismissal ?? 'out'})` : isAtCrease ? 'not out' : 'not out'}
                      </div>
                    </th>
                    <td className="px-2 py-2 text-right font-bold text-slate-900">{b.runs}</td>
                    <td className="px-2 py-2 text-right text-slate-700">{b.balls}</td>
                    <td className="px-2 py-2 text-right text-slate-700">{b.fours}</td>
                    <td className="px-2 py-2 text-right text-slate-700">{b.sixes}</td>
                    <td className="px-2.5 py-2 text-right text-slate-700">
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
      <dl className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs tabular-nums sm:text-sm">
        <div>
          <dt className="inline font-semibold text-slate-700">Extras: </dt>
          <dd className="inline text-slate-900">
            {inn.extras.total}{' '}
            <span className="text-slate-600">
              (wd {inn.extras.wides}, nb {inn.extras.noballs})
            </span>
          </dd>
        </div>
        <div>
          <dt className="inline font-semibold text-slate-700">Total: </dt>
          <dd className="inline font-bold text-slate-900">
            {inn.total}/{inn.wickets} ({inn.overs})
          </dd>
        </div>
      </dl>

      {/* Bowling Table */}
      <div
        role="region"
        aria-labelledby={bowlingId}
        tabIndex={0}
        className="overflow-x-auto rounded-lg border border-slate-200"
      >
        <table className="w-full min-w-[320px] border-collapse text-left text-xs tabular-nums sm:text-sm">
          <caption
            id={bowlingId}
            className="border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left text-xs font-semibold tracking-wide text-slate-700 uppercase"
          >
            Bowling ({inn.bowlingTeam})
          </caption>
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th scope="col" className="sticky left-0 bg-slate-50 px-2.5 py-2 font-semibold">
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
          <tbody className="divide-y divide-slate-100">
            {inn.bowling.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-2.5 py-3 text-center text-slate-500">
                  No bowling stats recorded yet.
                </td>
              </tr>
            ) : (
              inn.bowling.map((bw) => (
                <tr key={bw.player} className="bg-white">
                  <th
                    scope="row"
                    className="sticky left-0 whitespace-nowrap bg-white px-2.5 py-2 text-left font-medium text-slate-900"
                  >
                    {bw.player}
                  </th>
                  <td className="px-2 py-2 text-right text-slate-700">{bw.overs}</td>
                  <td className="px-2 py-2 text-right text-slate-700">{bw.runs}</td>
                  <td className="px-2 py-2 text-right font-bold text-slate-900">{bw.wickets}</td>
                  <td className="px-2.5 py-2 text-right text-slate-700">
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

export function ScorecardView({ scorecard, loading, error, onRetry }: Props) {
  if (loading && !scorecard) {
    return (
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="h-5 w-40 animate-pulse rounded bg-slate-200" />
        <div className="h-28 w-full animate-pulse rounded bg-slate-100" />
        <div className="h-24 w-full animate-pulse rounded bg-slate-100" />
      </div>
    );
  }

  if (error && !scorecard) {
    return (
      <div
        role="alert"
        className="space-y-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
      >
        <p className="font-semibold">Could not load scorecard</p>
        <p className="text-rose-800">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="min-h-[44px] rounded-md bg-rose-700 px-4 text-sm font-semibold text-white hover:bg-rose-800"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!scorecard || (scorecard.total === 0 && scorecard.legalBalls === 0 && scorecard.batting.length === 0)) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
        No deliveries yet for this match cycle. Scorecard will appear after the first ball.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
        >
          <span>Scorecard refresh failed: {error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-[36px] shrink-0 rounded bg-amber-900 px-3 font-semibold text-white"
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
