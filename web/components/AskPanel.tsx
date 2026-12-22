'use client';

import Link from 'next/link';
import { useState } from 'react';
import { askMatchQuestion, AskRequestError } from '@/lib/ask';

type QaItem = {
  id: number;
  question: string;
  answer: string;
};

type Props = {
  matchId: string;
  token: string | null;
};

const QUICK_QUESTIONS = [
  'What is the score?',
  'Who is the top scorer?',
  'Who is the best bowler?',
  'How many boundaries so far?',
  'What happened in the last over?',
  'What is the target and required rate?',
];

export function AskPanel({ matchId, token }: Props) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QaItem[]>([]);

  const submitQuestion = async (raw: string) => {
    const trimmed = raw.trim();
    if (!token || !trimmed || loading) return;
    setError(null);
    setLoading(true);
    try {
      const answer = await askMatchQuestion(matchId, token, trimmed);
      setHistory((prev) => [{ id: Date.now(), question: trimmed, answer }, ...prev].slice(0, 15));
      setQuestion('');
    } catch (err) {
      if (err instanceof AskRequestError && err.status === 429) {
        setError('Too many questions right now. Please wait a moment and try again.');
      } else if (err instanceof AskRequestError && err.status === 503) {
        setError('Question service is temporarily unavailable. Try again shortly.');
      } else {
        setError(err instanceof Error ? err.message : 'Could not answer question.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await submitQuestion(question);
  };

  return (
    <section
      aria-labelledby="ask-heading"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
    >
      <div>
        <h2 id="ask-heading" className="text-base font-bold text-slate-900">
          Ask the match
        </h2>
        <p className="mt-0.5 text-xs text-slate-600">
          Every number is calculated straight from stored ball data for the current match cycle.
        </p>
      </div>

      {!token ? (
        <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
          <Link
            href="/login"
            className="font-semibold text-emerald-800 underline hover:text-emerald-950"
          >
            Log in
          </Link>{' '}
          or{' '}
          <Link
            href="/signup"
            className="font-semibold text-emerald-800 underline hover:text-emerald-950"
          >
            create an account
          </Link>{' '}
          to ask questions about the match.
        </p>
      ) : (
        <>
          <form onSubmit={handleSubmit} className="space-y-2">
            <label htmlFor="ask-input" className="sr-only">
              Ask a factual question about the current match
            </label>
            <div className="flex items-stretch gap-2">
              <input
                id="ask-input"
                type="text"
                maxLength={200}
                required
                placeholder="Ask e.g. Who is the top scorer?"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                disabled={loading}
                className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400"
              />
              <button
                type="submit"
                disabled={loading || question.trim().length === 0}
                className="min-h-[44px] shrink-0 rounded-lg bg-emerald-800 px-4 text-sm font-bold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loading ? '...' : 'Ask'}
              </button>
            </div>
          </form>

          <div className="flex flex-wrap gap-1.5" aria-label="Example questions">
            {QUICK_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={loading}
                onClick={() => void submitQuestion(q)}
                className="min-h-[34px] rounded-full border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-800 hover:border-emerald-400 hover:bg-emerald-50 disabled:opacity-60"
              >
                {q}
              </button>
            ))}
          </div>
        </>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-900"
        >
          {error}
        </div>
      )}

      {history.length === 0 ? (
        <p className="py-4 text-center text-xs text-slate-500">
          Ask about score, run rate, top scorer, best bowler, player stats, extras, wickets,
          boundaries, last over, target, or required rate.
        </p>
      ) : (
        <ul className="space-y-3" aria-label="Match answers">
          {history.map((item) => (
            <li
              key={item.id}
              className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"
            >
              <p className="text-xs font-semibold text-slate-600">{item.question}</p>
              <p className="text-slate-900">{item.answer}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
