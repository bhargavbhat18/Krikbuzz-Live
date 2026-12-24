'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { askMatchQuestion, AskRequestError } from '@/lib/ask';
import {
  extractTranscript,
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  mapRecognitionError,
  speakText,
  stopSpeaking,
  type SpeechRecognitionLike,
  type VoiceState,
} from '@/lib/voice';

type QaItem = {
  id: number;
  question: string;
  answer: string;
};

type Props = {
  matchId: string;
  token: string | null;
  isActive: boolean;
  muted: boolean;
  onToggleMute: () => void;
  readCommentaryAloud: boolean;
  onToggleReadCommentary: () => void;
  speaking: boolean;
  onSpeakingChange: (speaking: boolean) => void;
};

const QUICK_QUESTIONS = [
  'What is the score?',
  'Who is the top scorer?',
  'Who is the best bowler?',
  'How many boundaries so far?',
  'What happened in the last over?',
  'What is the target and required rate?',
];

export function AskPanel({
  matchId,
  token,
  isActive,
  muted,
  onToggleMute,
  readCommentaryAloud,
  onToggleReadCommentary,
  speaking,
  onSpeakingChange,
}: Props) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QaItem[]>([]);

  const [sttSupported, setSttSupported] = useState(true);
  const [ttsSupported, setTtsSupported] = useState(true);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [voiceMessage, setVoiceMessage] = useState('');

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const heardTextRef = useRef('');
  const errorOccurredRef = useRef(false);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  useEffect(() => {
    const hasStt = Boolean(getSpeechRecognitionCtor());
    const hasTts = isSpeechSynthesisSupported();
    setSttSupported(hasStt);
    setTtsSupported(hasTts);
    if (!hasStt) {
      setVoiceState('unsupported');
      setVoiceMessage('Voice input is not supported in this browser. Typing still works.');
    }
  }, []);

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    if (!rec) return;
    recognitionRef.current = null;
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      rec.abort();
    } catch {
      // Ignore abort errors.
    }
    setVoiceState((prev) => (prev === 'listening' ? 'idle' : prev));
  }, []);

  const handleStopSpeaking = useCallback(() => {
    stopSpeaking();
    onSpeakingChange(false);
  }, [onSpeakingChange]);

  // Stop listening and speaking when leaving the Ask tab or hiding the browser tab.
  useEffect(() => {
    if (!isActive) {
      stopListening();
      handleStopSpeaking();
    }
  }, [isActive, stopListening, handleStopSpeaking]);

  useEffect(() => {
    const cancelAll = () => {
      stopListening();
      handleStopSpeaking();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        cancelAll();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', cancelAll);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', cancelAll);
      cancelAll();
    };
  }, [stopListening, handleStopSpeaking]);

  const readAnswerAloud = useCallback(
    (answer: string) => {
      if (mutedRef.current || !isSpeechSynthesisSupported()) return;
      speakText(answer, {
        muted: mutedRef.current,
        lang: 'en-IN',
        shouldSpeak: () => !mutedRef.current,
        onStart: () => onSpeakingChange(true),
        onEnd: () => onSpeakingChange(false),
        onError: () => onSpeakingChange(false),
      });
    },
    [onSpeakingChange],
  );

  const submitQuestion = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!token || !trimmed || loading) return;
      setError(null);
      setLoading(true);
      try {
        const answer = await askMatchQuestion(matchId, token, trimmed);
        setHistory((prev) => [{ id: Date.now(), question: trimmed, answer }, ...prev].slice(0, 15));
        setQuestion('');
        readAnswerAloud(answer);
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
    },
    [matchId, token, loading, readAnswerAloud],
  );

  const handleMicToggle = () => {
    if (!token) return;
    if (voiceState === 'listening') {
      stopListening();
      setVoiceMessage('');
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setSttSupported(false);
      setVoiceState('unsupported');
      setVoiceMessage('Voice input is not supported in this browser. Typing still works.');
      return;
    }

    handleStopSpeaking();
    heardTextRef.current = '';
    errorOccurredRef.current = false;

    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;

    rec.onstart = () => {
      if (recognitionRef.current !== rec) return;
      setVoiceState('listening');
      setVoiceMessage('Listening (en-IN)… speak your question.');
    };

    rec.onresult = (event) => {
      if (recognitionRef.current !== rec) return;
      const { transcript } = extractTranscript(event);
      if (transcript) {
        heardTextRef.current = transcript;
        setQuestion(transcript);
      }
    };

    rec.onerror = (event) => {
      if (recognitionRef.current !== rec) return;
      errorOccurredRef.current = true;
      const mapped = mapRecognitionError(event.error);
      setVoiceState(mapped.state);
      setVoiceMessage(mapped.message);
      recognitionRef.current = null;
    };

    rec.onend = () => {
      if (recognitionRef.current !== rec) return;
      recognitionRef.current = null;
      if (errorOccurredRef.current) return;

      const heard = heardTextRef.current.trim();
      if (!heard) {
        setVoiceState('no-speech');
        setVoiceMessage('Nothing heard. Try speaking again or type your question.');
        return;
      }

      setVoiceState('idle');
      setVoiceMessage(`Heard: "${heard}"`);
      setQuestion(heard);
      void submitQuestion(heard);
    };

    try {
      rec.start();
    } catch {
      recognitionRef.current = null;
      setVoiceState('error');
      setVoiceMessage('Could not start the microphone. You can still type your question.');
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    stopListening();
    await submitQuestion(question);
  };

  const isListening = voiceState === 'listening';

  return (
    <section
      aria-labelledby="ask-heading"
      className="glass-card space-y-4 rounded-2xl p-4 text-emerald-50"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="ask-heading" className="text-base font-bold text-white">
            Ask the match
          </h2>
          <p className="mt-0.5 text-xs text-emerald-100/80">
            Every number is calculated straight from stored ball data for the current match cycle.
          </p>
        </div>

        {/* Voice playback controls */}
        {ttsSupported && (
          <div className="flex items-center gap-1.5">
            {speaking && (
              <button
                type="button"
                onClick={handleStopSpeaking}
                className="min-h-[38px] rounded-full border border-rose-300/50 bg-rose-500/25 px-3.5 text-xs font-semibold text-rose-50 hover:bg-rose-500/35"
              >
                Stop
              </button>
            )}
            <button
              type="button"
              aria-pressed={muted}
              onClick={onToggleMute}
              className="glass-btn min-h-[38px] rounded-full px-3.5 text-xs font-semibold"
            >
              {muted ? 'Unmute' : 'Mute'}
            </button>
          </div>
        )}
      </div>

      {/* Optional live commentary readout toggle (off by default) */}
      {ttsSupported && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/15 bg-black/20 px-3.5 py-2.5">
          <div>
            <span id="read-commentary-label" className="block text-xs font-semibold text-white">
              Read commentary aloud
            </span>
            <span className="block text-[11px] text-emerald-100/75">
              Speaks only the newest live ball (never a backlog).
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={readCommentaryAloud}
            aria-labelledby="read-commentary-label"
            onClick={onToggleReadCommentary}
            className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition-colors ${
              readCommentaryAloud
                ? 'border-emerald-200/70 bg-emerald-400'
                : 'border-white/25 bg-white/15'
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-6 w-6 rounded-full bg-white shadow-xs transition-transform ${
                readCommentaryAloud ? 'translate-x-7' : 'translate-x-1'
              }`}
            />
            <span className="sr-only">{readCommentaryAloud ? 'On' : 'Off'}</span>
          </button>
        </div>
      )}

      {!token ? (
        <p className="rounded-2xl border border-white/10 bg-black/20 p-3 text-xs text-emerald-100">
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
          to ask questions about the match (by typing or voice).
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
                className="glass-input min-h-[44px] min-w-0 flex-1 rounded-full px-4 text-sm"
              />
              <button
                type="button"
                aria-label={isListening ? 'Stop listening' : 'Ask by voice'}
                aria-pressed={isListening}
                disabled={!sttSupported || loading}
                onClick={handleMicToggle}
                className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full px-3 text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  isListening
                    ? 'border border-rose-300 bg-rose-500 text-white'
                    : 'glass-btn'
                }`}
              >
                {isListening ? 'Stop' : 'Mic'}
              </button>
              <button
                type="submit"
                disabled={loading || question.trim().length === 0}
                className="glass-btn-primary min-h-[44px] shrink-0 rounded-full px-5 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loading ? '...' : 'Ask'}
              </button>
            </div>
          </form>

          {/* Voice status feedback (listening, permission denied, nothing heard, unsupported) */}
          {voiceMessage && (
            <p
              role="status"
              aria-live="polite"
              className={`rounded-xl border px-3 py-2 text-xs font-medium ${
                voiceState === 'listening'
                  ? 'border-emerald-300/45 bg-emerald-500/20 text-emerald-50'
                  : voiceState === 'denied' || voiceState === 'error'
                    ? 'border-rose-300/45 bg-rose-500/20 text-rose-50'
                    : 'border-white/15 bg-white/10 text-emerald-100'
              }`}
            >
              {voiceMessage}
            </p>
          )}

          <div className="flex flex-wrap gap-1.5" aria-label="Example questions">
            {QUICK_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={loading}
                onClick={() => void submitQuestion(q)}
                className="glass-btn min-h-[34px] rounded-full px-3 text-xs font-medium disabled:opacity-60"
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
          className="rounded-xl border border-rose-300/45 bg-rose-500/20 px-3 py-2 text-xs font-medium text-rose-50"
        >
          {error}
        </div>
      )}

      {history.length === 0 ? (
        <p className="py-4 text-center text-xs text-emerald-100/75">
          Ask about score, run rate, top scorer, best bowler, player stats, extras, wickets,
          boundaries, last over, target, or required rate.
        </p>
      ) : (
        <ul className="space-y-3" aria-label="Match answers">
          {history.map((item) => (
            <li
              key={item.id}
              className="space-y-1.5 rounded-2xl border border-white/15 bg-black/25 p-3.5 text-sm"
            >
              <p className="text-xs font-semibold text-emerald-200">{item.question}</p>
              <p className="text-white">{item.answer}</p>
              {ttsSupported && (
                <button
                  type="button"
                  disabled={muted}
                  onClick={() => readAnswerAloud(item.answer)}
                  className="glass-btn min-h-[34px] rounded-full px-3 text-xs font-semibold disabled:opacity-50"
                >
                  Read aloud
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
