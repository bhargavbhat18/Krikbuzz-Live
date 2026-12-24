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
      className="glass-panel flex flex-col overflow-hidden rounded-2xl"
    >
      <div className="flex items-center justify-between border-b border-white/15 bg-white/5 px-3.5 py-2.5">
        <h2 id="chat-heading" className="text-xs font-bold tracking-wider text-emerald-200 uppercase">
          Fan Chat
        </h2>
        <span className="text-[11px] text-emerald-200/75">AI moderated &middot; Last 50</span>
      </div>

      {/* Message list (no heavy blur inside scrolling container) */}
      <div className="max-h-[380px] min-h-[180px] overflow-y-auto p-3">
        {loading && messages.length === 0 ? (
          <div className="space-y-2.5" aria-busy="true" aria-label="Loading chat messages">
            <div className="h-10 w-3/4 animate-pulse rounded-xl bg-white/10" />
            <div className="h-10 w-2/3 animate-pulse rounded-xl bg-white/10" />
            <div className="h-10 w-4/5 animate-pulse rounded-xl bg-white/10" />
          </div>
        ) : loadError && messages.length === 0 ? (
          <div
            role="alert"
            className="space-y-2 rounded-xl border border-rose-300/40 bg-rose-500/20 p-3 text-xs text-rose-50"
          >
            <p className="font-semibold">Could not load chat messages</p>
            <p>{loadError}</p>
            <button
              type="button"
              onClick={onRetry}
              className="min-h-[40px] rounded-full bg-rose-500 px-4 font-bold text-white hover:bg-rose-400"
            >
              Retry
            </button>
          </div>
        ) : messages.length === 0 ? (
          <p className="py-10 text-center text-sm text-emerald-100/80">
            No messages yet. Say hello to other fans!
          </p>
        ) : (
          <ol className="space-y-2.5" aria-label="Chat messages">
            {messages.map((msg) => (
              <li
                key={msg.id}
                className="rounded-xl border border-white/10 bg-white/8 px-3 py-2 text-sm"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-xs font-bold text-emerald-200">
                    {msg.user}
                  </span>
                  <time
                    dateTime={msg.createdAt}
                    className="shrink-0 text-[11px] text-emerald-100/70 tabular-nums"
                  >
                    {formatTime(msg.createdAt)}
                  </time>
                </div>
                {/* Rendered strictly as plain text (safe against XSS) */}
                <p className="mt-0.5 break-words whitespace-pre-wrap text-white">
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
          className="flex items-center justify-between gap-2 border-t border-amber-300/30 bg-amber-500/20 px-3 py-1.5 text-xs text-amber-50"
        >
          <span>Chat refresh failed: {loadError}</span>
          <button
            type="button"
            onClick={onRetry}
            className="glass-btn-primary min-h-[32px] shrink-0 rounded-full px-3 font-bold"
          >
            Retry
          </button>
        </div>
      )}

      {/* Composer */}
      <div className="border-t border-white/15 bg-black/20 p-3">
        {feedback && (
          <div
            role="alert"
            className={`mb-2 rounded-xl border px-3 py-2 text-xs font-medium ${
              feedback.kind === 'blocked'
                ? 'border-rose-300/45 bg-rose-500/20 text-rose-50'
                : feedback.kind === 'ratelimit'
                  ? 'border-amber-300/45 bg-amber-500/20 text-amber-50'
                  : 'border-white/20 bg-white/10 text-emerald-50'
            }`}
          >
            {feedback.message}
          </div>
        )}

        {!token ? (
          <p className="text-center text-xs text-emerald-100">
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
                className="glass-input min-h-[44px] min-w-0 flex-1 rounded-full px-4 text-sm"
              />
              <button
                type="submit"
                disabled={sending || text.trim().length === 0}
                className="glass-btn-primary min-h-[44px] shrink-0 rounded-full px-5 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60"
              >
                {sending ? '...' : 'Send'}
              </button>
            </div>
            <p className="text-right text-[11px] text-emerald-200/75 tabular-nums">
              {text.length}/{CHAT_MAX_LENGTH}
            </p>
          </form>
        )}
      </div>
    </section>
  );
}
