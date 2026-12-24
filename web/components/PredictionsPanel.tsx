'use client';

import Link from 'next/link';
import { useState } from 'react';
import { PREDICTION_BUCKETS, submitPrediction } from '@/lib/predictions';
import type {
  LeaderboardEntry,
  OpenOverTarget,
  PredictionBucket,
  PredictionRecord,
} from '@/lib/types';

type Props = {
  matchId: string;
  token: string | null;
  openOver: OpenOverTarget | null;
  myPredictions: PredictionRecord[];
  leaderboard: LeaderboardEntry[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onChanged: () => void;
};

function resultBadge(p: PredictionRecord) {
  if (p.status === 'void') {
    return (
      <span className="inline-flex items-center rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-100">
        Voided
      </span>
    );
  }
  if (p.status === 'pending') {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-400/20 px-2.5 py-0.5 text-xs font-semibold text-amber-200 ring-1 ring-amber-300/35">
        Locked
      </span>
    );
  }
  const pts = p.points ?? 0;
  if (pts === 10) {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-400/25 px-2.5 py-0.5 text-xs font-bold text-emerald-100 ring-1 ring-emerald-300/45">
        +10 pts (Exact)
      </span>
    );
  }
  if (pts === 3) {
    return (
      <span className="inline-flex items-center rounded-full bg-sky-400/25 px-2.5 py-0.5 text-xs font-bold text-sky-100 ring-1 ring-sky-300/45">
        +3 pts (Close)
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-rose-400/25 px-2.5 py-0.5 text-xs font-semibold text-rose-100 ring-1 ring-rose-300/40">
      0 pts
    </span>
  );
}

export function PredictionsPanel({
  matchId,
  token,
  openOver,
  myPredictions,
  leaderboard,
  loading,
  error,
  onRetry,
  onChanged,
}: Props) {
  const [submitting, setSubmitting] = useState<PredictionBucket | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const openChoice = openOver
    ? myPredictions.find(
        (p) =>
          p.cycle === openOver.cycle &&
          p.innings === openOver.innings &&
          p.over === openOver.over,
      ) ?? null
    : null;

  const isLockedForOpenOver = openChoice !== null;

  const handlePredict = async (bucket: PredictionBucket) => {
    if (!token || !openOver || isLockedForOpenOver || submitting) return;
    setSubmitError(null);
    setSubmitting(bucket);
    try {
      await submitPrediction(matchId, token, {
        innings: openOver.innings,
        over: openOver.over,
        bucket,
      });
      onChanged();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not save prediction');
      onChanged();
    } finally {
      setSubmitting(null);
    }
  };

  if (loading && !openOver) {
    return (
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="h-5 w-44 animate-pulse rounded bg-white/15" />
        <div className="grid grid-cols-3 gap-2">
          <div className="h-12 animate-pulse rounded-xl bg-white/10" />
          <div className="h-12 animate-pulse rounded-xl bg-white/10" />
          <div className="h-12 animate-pulse rounded-xl bg-white/10" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-2xl border border-rose-300/45 bg-rose-500/20 px-3 py-2 text-xs text-rose-50"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-[36px] shrink-0 rounded-full bg-rose-500 px-3 font-bold text-white"
          >
            Retry
          </button>
        </div>
      )}

      {/* Open over prediction card */}
      <section
        aria-labelledby="predict-heading"
        className="glass-card space-y-3 rounded-2xl p-4 text-emerald-50"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="predict-heading" className="text-base font-bold text-white">
              {openOver
                ? `Predict runs in Over ${openOver.over + 1}`
                : 'Next over prediction'}
            </h2>
            {openOver && (
              <p className="text-xs text-emerald-200/80 tabular-nums">
                Match {openOver.cycle} &middot; Innings {openOver.innings} &middot; over index{' '}
                {openOver.over} (locks on first delivery, including wide/no-ball)
              </p>
            )}
          </div>
          {isLockedForOpenOver && (
            <span className="inline-flex items-center rounded-full bg-emerald-400/25 px-2.5 py-1 text-xs font-semibold text-emerald-100 ring-1 ring-emerald-300/40">
              Submitted
            </span>
          )}
        </div>

        <p className="text-xs text-emerald-100/85">
          Exact bucket: <strong className="text-white">10 pts</strong> &middot; Neighbouring bucket:{' '}
          <strong className="text-white">3 pts</strong> &middot; Includes extras.
        </p>

        {submitError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-300/45 bg-rose-500/20 px-3 py-2 text-xs font-medium text-rose-50"
          >
            {submitError}
          </div>
        )}

        <div
          role="group"
          aria-label="Run bucket prediction choices"
          className="grid grid-cols-3 gap-2"
        >
          {PREDICTION_BUCKETS.map((bucket) => {
            const selected = openChoice?.bucket === bucket;
            const disabled = !token || !openOver || isLockedForOpenOver || submitting !== null;
            return (
              <button
                key={bucket}
                type="button"
                aria-pressed={selected}
                disabled={disabled}
                onClick={() => handlePredict(bucket)}
                className={`min-h-[48px] rounded-2xl px-2 text-sm font-bold tabular-nums disabled:cursor-not-allowed disabled:opacity-60 ${
                  selected ? 'glass-btn-primary' : 'glass-btn'
                }`}
              >
                {submitting === bucket ? '...' : bucket}
              </button>
            );
          })}
        </div>

        {!token ? (
          <p className="text-xs text-emerald-100">
            <Link
              href="/login"
              className="font-semibold text-emerald-300 underline hover:text-white"
            >
              Log in
            </Link>{' '}
            or{' '}
            <Link
              href="/signup"
              className="font-semibold text-emerald-300 underline hover:text-white"
            >
              create an account
            </Link>{' '}
            to submit predictions.
          </p>
        ) : openChoice ? (
          <p className="text-xs font-medium text-emerald-200">
            Your choice: <strong className="text-white">{openChoice.bucket}</strong> runs for
            Innings {openChoice.innings}, Over {openChoice.over + 1}. It locks when the first ball
            is bowled.
          </p>
        ) : (
          <p className="text-xs text-emerald-100/80">
            Pick one bucket above before the first ball of Over{' '}
            {openOver ? openOver.over + 1 : '—'} is bowled.
          </p>
        )}
      </section>

      {/* My recent predictions & results */}
      {token && (
        <section
          aria-labelledby="my-predictions-heading"
          className="glass-panel space-y-2 rounded-2xl p-4"
        >
          <h3 id="my-predictions-heading" className="text-sm font-bold text-white">
            My predictions
          </h3>
          {myPredictions.length === 0 ? (
            <p className="text-xs text-emerald-100/75">You have not made any predictions yet.</p>
          ) : (
            <ul className="divide-y divide-white/10 text-xs sm:text-sm">
              {myPredictions.map((p) => {
                const isOpen =
                  openOver &&
                  p.cycle === openOver.cycle &&
                  p.innings === openOver.innings &&
                  p.over === openOver.over &&
                  p.status === 'pending';
                return (
                  <li
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <div className="tabular-nums">
                      <span className="font-semibold text-white">
                        Inn {p.innings} &middot; Over {p.over + 1}
                      </span>{' '}
                      <span className="text-emerald-200/85">(pick: {p.bucket})</span>
                      {p.status === 'scored' && p.actualRuns !== null && (
                        <span className="block text-xs text-emerald-100/75">
                          Actual: {p.actualRuns} runs
                        </span>
                      )}
                      {p.status === 'void' && (
                        <span className="block text-xs text-emerald-100/75">
                          Over never started
                        </span>
                      )}
                    </div>
                    <div>
                      {isOpen ? (
                        <span className="inline-flex items-center rounded-full bg-emerald-400/20 px-2.5 py-0.5 text-xs font-semibold text-emerald-100 ring-1 ring-emerald-300/40">
                          Open
                        </span>
                      ) : (
                        resultBadge(p)
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Live leaderboard */}
      <section className="glass-panel overflow-hidden rounded-2xl">
        <div
          role="region"
          aria-labelledby="leaderboard-caption"
          tabIndex={0}
          className="overflow-x-auto"
        >
          <table className="w-full min-w-[280px] border-collapse text-left text-xs tabular-nums sm:text-sm">
            <caption
              id="leaderboard-caption"
              className="border-b border-white/15 bg-white/5 px-3.5 py-2.5 text-left text-xs font-bold tracking-wider text-emerald-200 uppercase"
            >
              Leaderboard
            </caption>
            <thead className="bg-white/5 text-emerald-200/90">
              <tr>
                <th scope="col" className="w-16 px-3.5 py-2 font-semibold">
                  Rank
                </th>
                <th scope="col" className="px-3.5 py-2 font-semibold">
                  Fan
                </th>
                <th scope="col" className="px-3.5 py-2 text-right font-semibold">
                  Points
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {leaderboard.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-3.5 py-4 text-center text-emerald-100/75">
                    No scored predictions yet.
                  </td>
                </tr>
              ) : (
                leaderboard.map((entry, idx) => (
                  <tr key={`${entry.rank}-${entry.name}-${idx}`}>
                    <td className="px-3.5 py-2 font-semibold text-emerald-200">#{entry.rank}</td>
                    <th scope="row" className="px-3.5 py-2 font-medium text-white">
                      {entry.name}
                    </th>
                    <td className="px-3.5 py-2 text-right font-bold text-emerald-300">
                      {entry.points}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
