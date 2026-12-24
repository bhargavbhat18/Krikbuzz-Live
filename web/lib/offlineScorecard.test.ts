import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  formatLastUpdated,
  loadScorecardSnapshot,
  saveScorecardSnapshot,
  type StorageLike,
} from './offlineScorecard.ts';
import type { MatchScorecard } from './types.ts';

function makeStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
  };
}

const SAMPLE_SCORECARD: MatchScorecard = {
  matchId: 'demo',
  cycle: 1,
  currentInnings: 1,
  battingTeam: 'Mumbai Comets',
  bowlingTeam: 'Bengaluru Pulse',
  total: 45,
  wickets: 2,
  legalBalls: 30,
  overs: '5.0',
  runRate: 9,
  target: null,
  extras: { total: 2, wides: 2, noballs: 0 },
  striker: 'Rohan Verma',
  nonStriker: 'Karan Mehta',
  bowler: 'Neeraj Shetty',
  batting: [],
  bowling: [],
  innings: [],
};

test('saveScorecardSnapshot and loadScorecardSnapshot round-trip safely without tokens', () => {
  const storage = makeStorage();
  const savedAt = 1735000000000;
  saveScorecardSnapshot('demo', SAMPLE_SCORECARD, storage, savedAt);

  const loaded = loadScorecardSnapshot('demo', storage);
  assert.ok(loaded);
  assert.equal(loaded.savedAt, savedAt);
  assert.equal(loaded.scorecard.total, 45);
  assert.equal(loaded.scorecard.wickets, 2);

  // Ensure no token/authorization keys leaked into saved JSON.
  const raw = storage.getItem('krikbuzz_last_scorecard_demo') ?? '';
  assert.equal(/token|password|authorization/i.test(raw), false);

  // Different match returns null.
  assert.equal(loadScorecardSnapshot('other', storage), null);
});

test('loadScorecardSnapshot handles corrupt or incomplete storage entries', () => {
  const storage = makeStorage();
  storage.setItem('krikbuzz_last_scorecard_demo', '{bad json');
  assert.equal(loadScorecardSnapshot('demo', storage), null);

  storage.setItem('krikbuzz_last_scorecard_demo', JSON.stringify({ scorecard: {} }));
  assert.equal(loadScorecardSnapshot('demo', storage), null);

  assert.equal(formatLastUpdated(1735000000000).length > 0, true);
});

test('service worker keeps push handlers and refuses to cache POST, auth, or bearer requests', () => {
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /addEventListener\('notificationclick'/);
  assert.match(sw, /request\.method !== 'GET'/);
  assert.match(sw, /request\.headers\.has\('authorization'\)/);
  assert.match(sw, /\/api\/auth\//);
  assert.match(sw, /SHELL_CACHE/);
  assert.match(sw, /SCORECARD_CACHE/);
});
