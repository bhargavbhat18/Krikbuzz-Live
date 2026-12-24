import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTranscript,
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  LatestLineSpeaker,
  mapRecognitionError,
  speakText,
  stopSpeaking,
  type SpeechUtteranceLike,
} from './voice.ts';
import type { CommentaryMessage } from './types.ts';

function makeCommentary(seq: number, line: string): CommentaryMessage {
  return { type: 'commentary', matchId: 'demo', seq, line, source: 'template' };
}

test('getSpeechRecognitionCtor detects standard, webkit, and unsupported browsers', () => {
  class FakeStd {}
  class FakeWebkit {}

  assert.equal(getSpeechRecognitionCtor({}), null);
  assert.equal(getSpeechRecognitionCtor(null), null);
  assert.equal(getSpeechRecognitionCtor({ SpeechRecognition: FakeStd }), FakeStd as any);
  assert.equal(getSpeechRecognitionCtor({ webkitSpeechRecognition: FakeWebkit }), FakeWebkit as any);
});

test('isSpeechSynthesisSupported checks both speechSynthesis and SpeechSynthesisUtterance', () => {
  assert.equal(isSpeechSynthesisSupported({}), false);
  assert.equal(
    isSpeechSynthesisSupported({
      speechSynthesis: { speak: () => {}, cancel: () => {} },
      SpeechSynthesisUtterance: class {},
    }),
    true,
  );
});

test('mapRecognitionError maps denied, no-speech, audio-capture, aborted, and generic errors', () => {
  assert.equal(mapRecognitionError('not-allowed').state, 'denied');
  assert.match(mapRecognitionError('not-allowed').message, /denied/i);
  assert.equal(mapRecognitionError('service-not-allowed').state, 'denied');
  assert.equal(mapRecognitionError('no-speech').state, 'no-speech');
  assert.match(mapRecognitionError('no-speech').message, /Nothing heard/i);
  assert.equal(mapRecognitionError('aborted').state, 'idle');
  assert.equal(mapRecognitionError('network').state, 'error');
});

test('extractTranscript joins final and interim results cleanly', () => {
  const result = extractTranscript({
    results: [
      { isFinal: true, 0: { transcript: 'Who is' } },
      { isFinal: false, 0: { transcript: 'the top scorer' } },
    ],
  });
  assert.deepEqual(result, { transcript: 'Who is the top scorer', hasFinal: true });
});

test('LatestLineSpeaker is off by default, never speaks backlog, respects mute, and cancels previous speech', () => {
  const spoken: string[] = [];
  let stops = 0;

  const speaker = new LatestLineSpeaker({
    speak: (text) => spoken.push(text),
    stop: () => {
      stops += 1;
    },
  });

  // Off by default: must not speak even new lines.
  assert.equal(speaker.handleLiveCommentary(makeCommentary(1, 'Ball 1')), false);
  assert.equal(spoken.length, 0);

  // Sync baseline on initial load / reconnect without speaking.
  speaker.syncBaselineSeq(10);
  speaker.setEnabled(true);

  // Replayed backlog lines <= 10 must NEVER be spoken.
  assert.equal(speaker.handleLiveCommentary(makeCommentary(8, 'Old 8')), false);
  assert.equal(speaker.handleLiveCommentary(makeCommentary(10, 'Old 10')), false);
  assert.equal(spoken.length, 0);

  // New live line 11 IS spoken.
  assert.equal(speaker.handleLiveCommentary(makeCommentary(11, 'New 11')), true);
  assert.deepEqual(spoken, ['New 11']);

  // Muting stops active speech and silences future lines.
  speaker.setMuted(true);
  assert.ok(stops >= 1);
  assert.equal(speaker.handleLiveCommentary(makeCommentary(12, 'Muted 12')), false);
  assert.deepEqual(spoken, ['New 11']);

  // Unmuting does NOT speak the missed line 12 (backlog!), only newer line 13.
  speaker.setMuted(false);
  assert.equal(speaker.handleLiveCommentary(makeCommentary(12, 'Missed 12')), false);
  assert.equal(speaker.handleLiveCommentary(makeCommentary(13, 'Fresh 13')), true);
  assert.deepEqual(spoken, ['New 11', 'Fresh 13']);

  // Disabling calls stop.
  const stopsBefore = stops;
  speaker.setEnabled(false);
  assert.ok(stops > stopsBefore);
});

test('speakText and stopSpeaking cancel immediately, ignore stale callbacks, and handle iOS Safari pending queue', async () => {
  class FakeUtterance implements SpeechUtteranceLike {
    text: string;
    lang = '';
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  let cancels = 0;
  const spoken: FakeUtterance[] = [];
  let speakingEvents = 0;
  let endEvents = 0;

  const synth = {
    speaking: false,
    pending: false,
    cancel: () => {
      cancels += 1;
      synth.speaking = false;
      synth.pending = false;
    },
    speak: (u: FakeUtterance) => {
      synth.speaking = true;
      spoken.push(u);
    },
  };

  // Start speaking immediately when idle.
  const ok1 = speakText('First ball', {
    synth,
    UtteranceCtor: FakeUtterance,
    onStart: () => {
      speakingEvents += 1;
    },
    onEnd: () => {
      endEvents += 1;
    },
  });
  assert.equal(ok1, true);
  assert.equal(spoken.length, 1);
  const firstUtterance = spoken[0];
  const savedStaleOnStart = firstUtterance.onstart;
  const savedStaleOnEnd = firstUtterance.onend;

  // Immediate stopSpeaking cancels synth and detaches handlers.
  const cancelsBeforeStop = cancels;
  stopSpeaking(synth);
  assert.ok(cancels > cancelsBeforeStop);
  assert.equal(firstUtterance.onstart, null);
  assert.equal(firstUtterance.onend, null);

  // Even if browser still fires a saved stale callback, it is ignored.
  savedStaleOnStart?.();
  savedStaleOnEnd?.();
  assert.equal(speakingEvents, 0);
  assert.equal(endEvents, 0);

  // Simulate iOS Safari busy queue: cancel before defer timer fires -> speak() must NOT run!
  synth.speaking = true;
  synth.pending = true;
  speakText('Should not speak after cancel', {
    synth,
    UtteranceCtor: FakeUtterance,
    iosDeferMs: 30,
  });
  stopSpeaking(synth);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(spoken.length, 1, 'cancelled deferred utterance must never be spoken');

  // When shouldSpeak() returns false, speakText refuses immediately without touching speak().
  let allow = false;
  const blocked = speakText('Blocked while off', {
    synth,
    UtteranceCtor: FakeUtterance,
    shouldSpeak: () => allow,
  });
  assert.equal(blocked, false);
  assert.equal(spoken.length, 1);
});

test('LatestLineSpeaker blocks speech when canSpeak() returns false and stays off after dispose/reload', () => {
  const spoken: string[] = [];
  let stops = 0;
  let allow = true;

  const speaker = new LatestLineSpeaker({
    canSpeak: () => allow,
    speak: (text) => spoken.push(text),
    stop: () => {
      stops += 1;
    },
  });

  speaker.setEnabled(true);
  assert.equal(speaker.handleLiveCommentary(makeCommentary(1, 'Line 1')), true);
  assert.deepEqual(spoken, ['Line 1']);

  // External stale-state guard blocks speaking even if enabled flag were true.
  allow = false;
  assert.equal(speaker.handleLiveCommentary(makeCommentary(2, 'Line 2 blocked')), false);
  assert.deepEqual(spoken, ['Line 1']);

  // Re-allowing does NOT speak missed line 2.
  allow = true;
  assert.equal(speaker.handleLiveCommentary(makeCommentary(2, 'Line 2 replay')), false);

  // Dispose disables and cancels.
  const stopsBefore = stops;
  speaker.dispose();
  assert.equal(speaker.isEnabled(), false);
  assert.ok(stops > stopsBefore);
  assert.equal(speaker.handleLiveCommentary(makeCommentary(3, 'Line 3 after dispose')), false);

  // Simulated reload: brand-new instance starts OFF.
  const reloaded = new LatestLineSpeaker({ speak: (t) => spoken.push(t), stop: () => {} });
  assert.equal(reloaded.isEnabled(), false);
  assert.equal(reloaded.handleLiveCommentary(makeCommentary(4, 'Line 4 after reload')), false);
  assert.deepEqual(spoken, ['Line 1']);
});

test('stopSpeaking issues a follow-up cancel if iOS Safari leaves speech stuck in pending/speaking', async () => {
  let cancels = 0;
  const stickySynth = {
    speaking: true,
    pending: true,
    cancel: () => {
      cancels += 1;
    },
    speak: () => {},
  };

  stopSpeaking(stickySynth);
  assert.equal(cancels, 1);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(cancels, 2, 'follow-up cancel must fire on sticky iOS Safari speech queue');
});
