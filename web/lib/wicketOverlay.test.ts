import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldDismissOverlayOnKey,
  toWicketOverlayData,
  WICKET_OVERLAY_DURATION_MS,
  WicketOverlayTracker,
} from './wicketOverlay.ts';
import type { Ball } from './types.ts';

function makeBall(overrides: Partial<Ball> = {}): Ball {
  return {
    type: 'ball',
    seq: 1,
    cycle: 1,
    innings: 1,
    legalBalls: 1,
    runs: 12,
    wickets: 1,
    target: null,
    extra: null,
    wicket: true,
    over: 0,
    ball: 1,
    runRate: 12,
    battingTeam: 'Mumbai Comets',
    bowlingTeam: 'Bengaluru Pulse',
    striker: 'Rohan Verma',
    nonStriker: 'Karan Mehta',
    bowler: 'Neeraj Shetty',
    runsOffBat: 0,
    extraRuns: 0,
    extraType: null,
    dismissalType: 'bowled',
    playerOut: 'Rohan Verma',
    ...overrides,
  };
}

test('WicketOverlayTracker ignores history, reconnect replay, non-wickets, and duplicate seqs', () => {
  const tracker = new WicketOverlayTracker();
  tracker.setBaseline(10);

  // History ball never shows.
  assert.equal(tracker.consider(makeBall({ seq: 8 }), 'history'), null);
  assert.equal(tracker.consider(makeBall({ seq: 10 }), 'history'), null);

  // Live ball at or below baseline never shows.
  assert.equal(tracker.consider(makeBall({ seq: 10 }), 'live'), null);

  // Replayed wicket after reconnect never shows AND advances baseline + marks seen.
  assert.equal(tracker.consider(makeBall({ seq: 11 }), 'replay'), null);
  assert.equal(tracker.consider(makeBall({ seq: 11 }), 'live'), null);

  // Live non-wicket never shows.
  assert.equal(
    tracker.consider(makeBall({ seq: 12, wicket: false, dismissalType: null, playerOut: null }), 'live'),
    null,
  );

  // First new live wicket shows with exact batter, dismissal, bowler, and score.
  const shown = tracker.consider(
    makeBall({
      seq: 13,
      playerOut: 'Karan Mehta',
      dismissalType: 'caught',
      bowler: 'Ritesh Das',
      runs: 24,
      wickets: 2,
    }),
    'live',
  );
  assert.deepEqual(shown, {
    seq: 13,
    batter: 'Karan Mehta',
    howOut: 'caught',
    bowler: 'Ritesh Das',
    score: '24/2',
  });

  // Same seq never shows twice.
  assert.equal(tracker.consider(makeBall({ seq: 13 }), 'live'), null);

  // Next distinct live wicket DOES show.
  const next = tracker.consider(makeBall({ seq: 14 }), 'live');
  assert.equal(next?.seq, 14);
});

test('toWicketOverlayData falls back safely when optional fields are missing', () => {
  const data = toWicketOverlayData(
    makeBall({
      seq: 42,
      playerOut: null,
      striker: 'Arjun Nair',
      dismissalType: null,
      bowler: 'Ankit Tiwari',
      runs: 88,
      wickets: 5,
    }),
  );
  assert.deepEqual(data, {
    seq: 42,
    batter: 'Arjun Nair',
    howOut: 'out',
    bowler: 'Ankit Tiwari',
    score: '88/5',
  });
});

test('overlay duration is 3 seconds and Escape dismisses it', () => {
  assert.equal(WICKET_OVERLAY_DURATION_MS, 3000);
  assert.equal(shouldDismissOverlayOnKey('Escape'), true);
  assert.equal(shouldDismissOverlayOnKey('Enter'), false);
  assert.equal(shouldDismissOverlayOnKey(' '), false);
});
