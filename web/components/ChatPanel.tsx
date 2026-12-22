'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CHAT_MAX_LENGTH, ChatRequestError, postChatMessage } from '@/lib/chat';
import type { ChatMessage } from '@/lib/types';

type FeedbackState =
  | { kind: 'blocked'; message: string }
  | { kind: 'ratelimit'; message: string }
  | { kind: 'unavailable'; message: string }
  | { kind: 'error'; message: string }
  | null;

type Props = {
  matchId: string;
  token: string | null;
  messages: ChatMessage[];
  loading: boolean;
  loadError: string | null;
  onRetry: () => void;
  onMessageSent: (message: ChatMessage) => void;
};

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function ChatPanel({
  matchId,
  token,
  messages,
  loading,
  loadError,
  onRetry,
  onMessageSent,
}: Props) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState>(null);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!token || !trimmed || sending) return;
    setFeedback(null);
    setSending(true);
    try {
      const saved = await postChatMessage(matchId, token, trimmed);
      onMessageSent(saved);
      setText('');
    } catch (err) {
      if (err instanceof ChatRequestError) {
        if (err.status === 422) {
          setFeedback({
            kind: 'blocked',
            message: 'Message blocked by moderation. Keep chat respectful.',
          });
        } else if (err.status === 429) {
          setFeedback({
            kind: 'ratelimit',
            message: 'Slow down — limit is 5 messages per 10 seconds.',
          });
        } else if (err.status === 503) {
          setFeedback({
            kind: 'unavailable',
            message: 'Moderation is temporarily unavailable, so your message was not posted.',
          });
        } else {
          setFeedback({ kind: 'error', message: err.message });
        }
      } else {
        setFeedback({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Could not send message.',
        });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-labelledby="chat-heading"
      className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
        <h2 id="chat-heading" className="text-xs font-bold tracking-wide text-slate-700 uppercase">
          Fan Chat
        </h2>
        <span className="text-[11px] text-slate-500">AI moderated &middot; Last 50</span>
      </div>

      {/* Message list */}
      <div className="max-h-[380px] min-h-[180px] overflow-y-auto p-3">
        {loading && messages.length === 0 ? (
          <div className="space-y-2.5" aria-busy="true" aria-label="Loading chat messages">
            <div className="h-10 w-3/4 animate-pulse rounded-lg bg-slate-100" />
            <div className="h-10 w-2/3 animate-pulse rounded-lg bg-slate-100" />
            <div className="h-10 w-4/5 animate-pulse rounded-lg bg-slate-100" />
          </div>
        ) : loadError && messages.length === 0 ? (
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900"
          >
            <p className="font-semibold">Could not load chat messages</p>
            <p>{loadError}</p>
            <button
              type="button"
              onClick={onRetry}
              className="min-h-[40px] rounded-md bg-rose-700 px-3 font-semibold text-white hover:bg-rose-800"
            >
              Retry
            </button>
          </div>
        ) : messages.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">
            No messages yet. Say hello to other fans!
          </p>
        ) : (
          <ol className="space-y-2.5" aria-label="Chat messages">
            {messages.map((msg) => (
              <li
                key={msg.id}
                className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-sm"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-xs font-bold text-emerald-900">
                    {msg.user}
                  </span>
                  <time
                    dateTime={msg.createdAt}
                    className="shrink-0 text-[11px] text-slate-500 tabular-nums"
                  >
                    {formatTime(msg.createdAt)}
                  </time>
                </div>
                {/* Rendered strictly as plain text (safe against XSS) */}
                <p className="mt-0.5 break-words whitespace-pre-wrap text-slate-900">
                  {msg.text}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>

      {/* Inline error when refresh fails while old messages are shown */}
      {loadError && messages.length > 0 && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-t border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-950"
        >
          <span>Chat refresh failed: {loadError}</span>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-[32px] shrink-0 rounded bg-amber-900 px-2.5 font-semibold text-white"
          >
            Retry
          </button>
        </div>
      )}

      {/* Composer */}
      <div className="border-t border-slate-200 bg-white p-3">
        {feedback && (
          <div
            role="alert"
            className={`mb-2 rounded-lg border px-3 py-2 text-xs font-medium ${
              feedback.kind === 'blocked'
                ? 'border-rose-300 bg-rose-50 text-rose-900'
                : feedback.kind === 'ratelimit'
                  ? 'border-amber-300 bg-amber-50 text-amber-950'
                  : 'border-slate-300 bg-slate-100 text-slate-900'
            }`}
          >
            {feedback.message}
          </div>
        )}

        {!token ? (
          <p className="text-center text-xs text-slate-700">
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
            to join fan chat.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-2">
            <label htmlFor="chat-input" className="sr-only">
              Chat message
            </label>
            <div className="flex items-stretch gap-2">
              <input
                id="chat-input"
                name="chat"
                type="text"
                maxLength={CHAT_MAX_LENGTH}
                required
                placeholder="Write a message..."
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={sending}
                className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400"
              />
              <button
                type="submit"
                disabled={sending || text.trim().length === 0}
                className="min-h-[44px] shrink-0 rounded-lg bg-emerald-800 px-4 text-sm font-bold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {sending ? '...' : 'Send'}
              </button>
            </div>
            <p className="text-right text-[11px] text-slate-500 tabular-nums">
              {text.length}/{CHAT_MAX_LENGTH}
            </p>
          </form>
        )}
      </div>
    </section>
  );
}
