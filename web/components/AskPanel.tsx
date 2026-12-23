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
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopListening();
        handleStopSpeaking();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stopListening();
      handleStopSpeaking();
    };
  }, [stopListening, handleStopSpeaking]);

  const readAnswerAloud = useCallback(
    (answer: string) => {
      if (mutedRef.current || !isSpeechSynthesisSupported()) return;
      speakText(answer, {
        muted: mutedRef.current,
        lang: 'en-IN',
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
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="ask-heading" className="text-base font-bold text-slate-900">
            Ask the match
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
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
                className="min-h-[40px] rounded-lg border border-rose-300 bg-rose-50 px-3 text-xs font-semibold text-rose-900 hover:bg-rose-100"
              >
                Stop
              </button>
            )}
            <button
              type="button"
              aria-pressed={muted}
              onClick={onToggleMute}
              className="min-h-[40px] rounded-lg border border-slate-300 bg-slate-50 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-100"
            >
              {muted ? 'Unmute' : 'Mute'}
            </button>
          </div>
        )}
      </div>

      {/* Optional live commentary readout toggle (off by default) */}
      {ttsSupported && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <div>
            <span id="read-commentary-label" className="block text-xs font-semibold text-slate-800">
              Read commentary aloud
            </span>
            <span className="block text-[11px] text-slate-600">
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
                ? 'border-emerald-700 bg-emerald-700'
                : 'border-slate-300 bg-slate-200'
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
                className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400"
              />
              <button
                type="button"
                aria-label={isListening ? 'Stop listening' : 'Ask by voice'}
                aria-pressed={isListening}
                disabled={!sttSupported || loading}
                onClick={handleMicToggle}
                className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border px-2.5 text-xs font-bold transition-colors ${
                  isListening
                    ? 'border-rose-700 bg-rose-600 text-white'
                    : 'border-slate-300 bg-slate-50 text-slate-800 hover:bg-emerald-50 hover:border-emerald-400'
                } disabled:cursor-not-allowed disabled:opacity-50`}
              >
                {isListening ? 'Stop' : 'Mic'}
              </button>
              <button
                type="submit"
                disabled={loading || question.trim().length === 0}
                className="min-h-[44px] shrink-0 rounded-lg bg-emerald-800 px-4 text-sm font-bold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60"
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
              className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                voiceState === 'listening'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                  : voiceState === 'denied' || voiceState === 'error'
                    ? 'border-rose-200 bg-rose-50 text-rose-900'
                    : 'border-slate-200 bg-slate-50 text-slate-700'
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
              className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"
            >
              <p className="text-xs font-semibold text-slate-600">{item.question}</p>
              <p className="text-slate-900">{item.answer}</p>
              {ttsSupported && (
                <button
                  type="button"
                  disabled={muted}
                  onClick={() => readAnswerAloud(item.answer)}
                  className="min-h-[32px] rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800 hover:bg-emerald-50 disabled:opacity-50"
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
