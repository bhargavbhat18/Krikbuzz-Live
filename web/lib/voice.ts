import type { CommentaryMessage } from './types.ts';

export type VoiceState =
  | 'idle'
  | 'listening'
  | 'denied'
  | 'no-speech'
  | 'unsupported'
  | 'error';

export type SpeechRecognitionResultEventLike = {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
};

export type SpeechRecognitionErrorEventLike = {
  error: string;
};

export type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export type SpeechUtteranceLike = {
  text?: string;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

export type SpeechSynthLike = {
  cancel: () => void;
  speak: (utterance: any) => void;
  speaking?: boolean;
  pending?: boolean;
};

export const READ_COMMENTARY_STORAGE_KEY = 'krikbuzz_read_commentary_aloud';

// Module-level speech state keeps active utterance referenced (prevents iOS Safari GC bug)
// and invalidates any stale timer/callback the instant speech is cancelled.
let speechGeneration = 0;
let activeUtterance: SpeechUtteranceLike | null = null;
let pendingSpeakTimer: ReturnType<typeof setTimeout> | null = null;
let pendingCancelTimer: ReturnType<typeof setTimeout> | null = null;

function clearSpeechTimers() {
  if (pendingSpeakTimer !== null) {
    clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  if (pendingCancelTimer !== null) {
    clearTimeout(pendingCancelTimer);
    pendingCancelTimer = null;
  }
}

export function getSpeechGeneration(): number {
  return speechGeneration;
}

export function persistReadCommentaryPref(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(READ_COMMENTARY_STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {
    // Ignore storage errors (private mode, blocked storage).
  }
}

export function getSpeechRecognitionCtor(
  win: unknown = typeof window !== 'undefined' ? window : undefined,
): SpeechRecognitionCtor | null {
  if (!win || typeof win !== 'object') return null;
  const w = win as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechSynthesisSupported(
  win: unknown = typeof window !== 'undefined' ? window : undefined,
): boolean {
  if (!win || typeof win !== 'object') return false;
  const w = win as { speechSynthesis?: SpeechSynthLike; SpeechSynthesisUtterance?: unknown };
  return (
    Boolean(w.speechSynthesis) &&
    typeof w.speechSynthesis?.speak === 'function' &&
    typeof w.speechSynthesis?.cancel === 'function' &&
    typeof w.SpeechSynthesisUtterance === 'function'
  );
}

export function mapRecognitionError(errorCode: string): { state: VoiceState; message: string } {
  if (errorCode === 'not-allowed' || errorCode === 'service-not-allowed') {
    return {
      state: 'denied',
      message: 'Microphone permission denied. You can still type your question.',
    };
  }
  if (errorCode === 'no-speech') {
    return {
      state: 'no-speech',
      message: 'Nothing heard. Try speaking again or type your question.',
    };
  }
  if (errorCode === 'audio-capture') {
    return {
      state: 'error',
      message: 'No microphone found. You can still type your question.',
    };
  }
  if (errorCode === 'aborted') {
    return { state: 'idle', message: '' };
  }
  return {
    state: 'error',
    message: 'Voice input failed. You can still type your question.',
  };
}

export function extractTranscript(event: SpeechRecognitionResultEventLike): {
  transcript: string;
  hasFinal: boolean;
} {
  let transcript = '';
  let hasFinal = false;
  for (let i = 0; i < event.results.length; i += 1) {
    const result = event.results[i];
    const text = result?.[0]?.transcript ?? '';
    if (text) {
      transcript += (transcript ? ' ' : '') + text.trim();
    }
    if (result?.isFinal) hasFinal = true;
  }
  return { transcript: transcript.trim(), hasFinal };
}

export function stopSpeaking(
  synth: SpeechSynthLike | null = typeof window !== 'undefined'
    ? (window.speechSynthesis ?? null)
    : null,
): void {
  speechGeneration += 1;
  const gen = speechGeneration;
  clearSpeechTimers();

  if (activeUtterance) {
    activeUtterance.onstart = null;
    activeUtterance.onend = null;
    activeUtterance.onerror = null;
    activeUtterance = null;
  }

  if (!synth) return;
  try {
    synth.cancel();
    // iOS Safari can leave an utterance stuck in pending/speaking right after cancel().
    if (synth.speaking || synth.pending) {
      pendingCancelTimer = setTimeout(() => {
        pendingCancelTimer = null;
        if (gen !== speechGeneration) return;
        try {
          if (synth.speaking || synth.pending) {
            synth.cancel();
          }
        } catch {
          // Ignore follow-up cancel errors.
        }
      }, 60);
    }
  } catch {
    // Ignore browser speech cancel errors.
  }
}

export function speakText(
  text: string,
  options?: {
    muted?: boolean;
    lang?: string;
    shouldSpeak?: () => boolean;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: () => void;
    synth?: SpeechSynthLike | null;
    UtteranceCtor?: new (t: string) => SpeechUtteranceLike;
    iosDeferMs?: number;
  },
): boolean {
  if (options?.muted || !text.trim()) return false;
  if (options?.shouldSpeak && !options.shouldSpeak()) return false;

  const synth =
    options?.synth !== undefined
      ? options.synth
      : typeof window !== 'undefined'
        ? (window.speechSynthesis ?? null)
        : null;
  const UtteranceCtor =
    options?.UtteranceCtor !== undefined
      ? options.UtteranceCtor
      : typeof window !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function'
        ? (window.SpeechSynthesisUtterance as unknown as new (t: string) => SpeechUtteranceLike)
        : null;

  if (!synth || typeof synth.speak !== 'function' || typeof synth.cancel !== 'function' || !UtteranceCtor) {
    return false;
  }

  const wasBusy = Boolean(synth.speaking || synth.pending);

  // Cancel any active or queued utterance and bump generation so stale callbacks are ignored.
  stopSpeaking(synth);
  const myGen = speechGeneration;

  const startUtterance = () => {
    if (myGen !== speechGeneration) return;
    if (options?.shouldSpeak && !options.shouldSpeak()) return;

    try {
      const utterance = new UtteranceCtor(text);
      utterance.lang = options?.lang ?? 'en-IN';
      utterance.onstart = () => {
        if (myGen !== speechGeneration) return;
        if (options?.shouldSpeak && !options.shouldSpeak()) {
          stopSpeaking(synth);
          return;
        }
        options?.onStart?.();
      };
      utterance.onend = () => {
        if (myGen !== speechGeneration) return;
        activeUtterance = null;
        options?.onEnd?.();
      };
      utterance.onerror = () => {
        if (myGen !== speechGeneration) return;
        activeUtterance = null;
        options?.onError?.();
      };
      activeUtterance = utterance;
      synth.speak(utterance as SpeechSynthesisUtterance);
    } catch {
      if (myGen === speechGeneration) {
        activeUtterance = null;
        options?.onError?.();
      }
    }
  };

  // Defer slightly when cancelling an active/pending utterance so iOS Safari does not
  // ignore cancel() or replay old queued speech on the same tick.
  const deferMs = options?.iosDeferMs ?? 50;
  if (wasBusy && deferMs > 0) {
    pendingSpeakTimer = setTimeout(() => {
      pendingSpeakTimer = null;
      startUtterance();
    }, deferMs);
    return true;
  }

  startUtterance();
  return true;
}

/**
 * Ensures "Read commentary aloud" only ever speaks the newest live commentary line,
 * never replaying a backlog after initial load or reconnect, and never speaking
 * while disabled or muted.
 */
export class LatestLineSpeaker {
  private enabled = false;
  private muted = false;
  private lastSpokenSeq = 0;
  private readonly speakFn: (text: string) => void;
  private readonly stopFn: () => void;
  private readonly canSpeakFn?: () => boolean;

  constructor(deps: {
    speak: (text: string) => void;
    stop: () => void;
    canSpeak?: () => boolean;
  }) {
    this.speakFn = deps.speak;
    this.stopFn = deps.stop;
    this.canSpeakFn = deps.canSpeak;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Advance baseline seq without speaking (used on initial load and reconnect replay). */
  syncBaselineSeq(seq: number): void {
    if (seq > this.lastSpokenSeq) {
      this.lastSpokenSeq = seq;
    }
  }

  setEnabled(enabled: boolean, currentMaxSeq?: number): void {
    this.enabled = enabled;
    if (typeof currentMaxSeq === 'number' && currentMaxSeq > this.lastSpokenSeq) {
      this.lastSpokenSeq = currentMaxSeq;
    }
    if (!enabled) {
      this.stopFn();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.stopFn();
    }
  }

  /** Speaks ONLY if enabled, unmuted, allowed by canSpeak(), and strictly newer than lastSpokenSeq. */
  handleLiveCommentary(msg: CommentaryMessage): boolean {
    if (msg.seq > this.lastSpokenSeq) {
      // Check gates before updating or speaking so skipped balls never become backlog later.
      if (!this.enabled || this.muted || (this.canSpeakFn && !this.canSpeakFn())) {
        this.lastSpokenSeq = msg.seq;
        return false;
      }
      this.lastSpokenSeq = msg.seq;
      this.speakFn(msg.line);
      return true;
    }
    return false;
  }

  dispose(): void {
    this.enabled = false;
    this.stopFn();
  }

  getLastSpokenSeq(): number {
    return this.lastSpokenSeq;
  }
}
