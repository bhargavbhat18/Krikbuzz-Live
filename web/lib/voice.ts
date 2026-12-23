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

export type SpeechSynthLike = {
  cancel: () => void;
  speak: (utterance: any) => void;
};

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
  if (!synth) return;
  try {
    synth.cancel();
  } catch {
    // Ignore browser speech cancel errors.
  }
}

export function speakText(
  text: string,
  options?: {
    muted?: boolean;
    lang?: string;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: () => void;
  },
): boolean {
  if (options?.muted || !text.trim()) return false;
  if (!isSpeechSynthesisSupported()) return false;

  const synth = window.speechSynthesis;
  try {
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = options?.lang ?? 'en-IN';
    utterance.onstart = () => options?.onStart?.();
    utterance.onend = () => options?.onEnd?.();
    utterance.onerror = () => options?.onError?.();
    synth.speak(utterance);
    return true;
  } catch {
    options?.onError?.();
    return false;
  }
}

/**
 * Ensures "Read commentary aloud" only ever speaks the newest live commentary line,
 * never replaying a backlog after initial load or reconnect.
 */
export class LatestLineSpeaker {
  private enabled = false;
  private muted = false;
  private lastSpokenSeq = 0;
  private readonly speakFn: (text: string) => void;
  private readonly stopFn: () => void;

  constructor(deps: { speak: (text: string) => void; stop: () => void }) {
    this.speakFn = deps.speak;
    this.stopFn = deps.stop;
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

  /** Speaks ONLY if enabled, unmuted, and strictly newer than lastSpokenSeq. */
  handleLiveCommentary(msg: CommentaryMessage): boolean {
    if (!this.enabled || this.muted) {
      if (msg.seq > this.lastSpokenSeq) this.lastSpokenSeq = msg.seq;
      return false;
    }
    if (msg.seq <= this.lastSpokenSeq) {
      return false;
    }
    this.lastSpokenSeq = msg.seq;
    this.stopFn();
    this.speakFn(msg.line);
    return true;
  }

  getLastSpokenSeq(): number {
    return this.lastSpokenSeq;
  }
}
