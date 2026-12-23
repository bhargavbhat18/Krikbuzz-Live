import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTranscript,
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  LatestLineSpeaker,
  mapRecognitionError,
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
