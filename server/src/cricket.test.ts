import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apply,
  computeScorecard,
  deriveStateFromBalls,
  MAX_LEGAL_BALLS_PER_BOWLER,
  nextState,
  randomOutcome,
  start,
  TEAMS,
  type Ball,
  type Outcome,
} from './cricket.ts';

function seededRng(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function play(outcomes: Outcome[], initial = start(), startSeq = 1) {
  const balls: Ball[] = [];
  let state = initial;
  let seq = startSeq;
  for (const o of outcomes) {
    const ball = apply(state, o, seq++, () => 0);
    balls.push(ball);
    state = nextState(state, ball);
  }
  return { balls, state };
}

test('wide adds a run but not a legal ball', () => {
  const b = apply(start(), { runs: 1, extra: 'wide', wicket: false }, 1);
  assert.equal(b.runs, 1);
  assert.equal(b.legalBalls, 0);
  assert.equal(b.runsOffBat, 0);
  assert.equal(b.extraRuns, 1);
  assert.equal(b.extraType, 'wide');
  assert.equal(b.extra, 'wide');
});

test('second innings starts after 120 legal balls', () => {
  const b = apply({ ...start(), legalBalls: 120, runs: 150 }, { runs: 0, extra: null, wicket: false }, 9);
  assert.equal(b.innings, 2);
  assert.equal(b.target, 151);
  assert.equal(b.battingTeam, TEAMS[1].name);
  assert.equal(b.bowlingTeam, TEAMS[0].name);
});

test('two fictional teams each have 11 unique players and at least 5 bowlers', () => {
  assert.equal(TEAMS.length, 2);
  for (const team of TEAMS) {
    assert.equal(team.players.length, 11);
    assert.equal(new Set(team.players).size, 11);
    assert.ok(team.bowlers.length >= 5);
    for (const bowler of team.bowlers) {
      assert.ok(team.players.includes(bowler));
    }
  }
});

test('every ball stores player, team, run breakdown, extra, and wicket details', () => {
  const { balls } = play([
    { runs: 4, extra: null, wicket: false },
    { runs: 1, extra: 'wide', wicket: false },
    { runs: 5, extra: 'noball', runsOffBat: 4, extraRuns: 1, extraType: 'noball', wicket: false },
    { runs: 0, extra: null, wicket: true, dismissalType: 'caught' },
  ]);

  assert.equal(balls[0].battingTeam, TEAMS[0].name);
  assert.equal(balls[0].bowlingTeam, TEAMS[1].name);
  assert.equal(balls[0].striker, TEAMS[0].players[0]);
  assert.equal(balls[0].nonStriker, TEAMS[0].players[1]);
  assert.equal(balls[0].runsOffBat, 4);
  assert.equal(balls[0].extraRuns, 0);
  assert.equal(balls[0].extraType, null);
  assert.equal(balls[0].dismissalType, null);
  assert.equal(balls[0].playerOut, null);

  assert.equal(balls[1].extraType, 'wide');
  assert.equal(balls[1].extraRuns, 1);
  assert.equal(balls[1].runsOffBat, 0);

  assert.equal(balls[2].extraType, 'noball');
  assert.equal(balls[2].extraRuns, 1);
  assert.equal(balls[2].runsOffBat, 4);
  assert.equal(balls[2].runs, 10);

  assert.equal(balls[3].wicket, true);
  assert.equal(balls[3].dismissalType, 'caught');
  assert.equal(balls[3].playerOut, balls[3].striker);
});

test('strike rotates on odd running runs and not on even runs', () => {
  const [a, b] = TEAMS[0].players;
  const { balls } = play([
    { runs: 1, extra: null, wicket: false }, // A -> B
    { runs: 2, extra: null, wicket: false }, // B stays
    { runs: 3, extra: null, wicket: false }, // B -> A
    { runs: 4, extra: null, wicket: false }, // A stays
    { runs: 0, extra: null, wicket: false }, // A stays
  ]);

  assert.deepEqual(
    balls.map((ball) => ball.striker),
    [a, b, b, a, a],
  );
});

test('over change swaps strike and changes bowler; odd run on ball 6 swaps twice', () => {
  const [a, b] = TEAMS[0].players;

  // 5 dots + 0 runs = over ends, strike swaps A -> B, bowler changes.
  const evenEnd = play([
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
  ]);
  assert.equal(evenEnd.balls[5].striker, a);
  assert.equal(evenEnd.balls[6].striker, b);
  assert.equal(evenEnd.balls[6].over, 1);
  assert.equal(evenEnd.balls[6].ball, 1);
  assert.notEqual(evenEnd.balls[6].bowler, evenEnd.balls[5].bowler);
  for (let i = 1; i < 6; i += 1) {
    assert.equal(evenEnd.balls[i].bowler, evenEnd.balls[0].bowler);
  }

  // 5 dots + 1 run = odd run swaps A->B, end of over swaps B->A (A retains strike!).
  const oddEnd = play([
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 1, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
  ]);
  assert.equal(oddEnd.balls[5].striker, a);
  assert.equal(oddEnd.balls[6].striker, a);
  assert.equal(oddEnd.balls[6].nonStriker, b);
  assert.notEqual(oddEnd.balls[6].bowler, oddEnd.balls[5].bowler);
});

test('wides and no-balls do not count as legal balls or finish an over', () => {
  const { balls } = play([
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 1, extra: 'wide', wicket: false },
    { runs: 1, extra: 'noball', wicket: false },
    { runs: 0, extra: null, wicket: false },
  ]);

  assert.equal(balls[5].legalBalls, 5);
  assert.equal(balls[6].legalBalls, 5);
  assert.equal(balls[5].bowler, balls[0].bowler);
  assert.equal(balls[6].bowler, balls[0].bowler);
  assert.equal(balls[7].legalBalls, 6);
  assert.equal(balls[7].bowler, balls[0].bowler);

  const sc = computeScorecard(balls);
  const opener = sc.batting.find((l) => l.player === TEAMS[0].players[0])!;
  // Faced 6 legal balls + 1 no-ball (wide excluded from balls faced).
  assert.equal(opener.balls, 7);
  assert.deepEqual(sc.extras, { total: 2, wides: 1, noballs: 1 });
  assert.equal(sc.overs, '1.0');
  assert.equal(sc.bowling[0].runs, 2);
  assert.equal(sc.bowling[0].overs, '1.0');
});

test('wicket brings in next batter, handles last-ball wicket, and ends innings at 10 wickets', () => {
  const [a, b, c, d] = TEAMS[0].players;

  // Wicket on ball 1 replaces A with C at striker's end.
  const first = play([
    { runs: 0, extra: null, wicket: true, dismissalType: 'bowled' },
    { runs: 0, extra: null, wicket: false },
  ]);
  assert.equal(first.balls[0].playerOut, a);
  assert.equal(first.balls[1].striker, c);
  assert.equal(first.balls[1].nonStriker, b);

  // Wicket on ball 6 replaces A with C, then end-of-over swap puts B on strike.
  const overEnd = play([
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: false },
    { runs: 0, extra: null, wicket: true, dismissalType: 'lbw' },
    { runs: 0, extra: null, wicket: false },
  ]);
  assert.equal(overEnd.balls[5].playerOut, a);
  assert.equal(overEnd.balls[6].striker, b);
  assert.equal(overEnd.balls[6].nonStriker, c);
  assert.notEqual(overEnd.balls[6].nonStriker, d);

  // 10 wickets end innings 1 and start innings 2 with target = runs + 1.
  const allOut = play([
    { runs: 4, extra: null, wicket: false },
    ...Array.from({ length: 10 }, () => ({
      runs: 0,
      extra: null as null,
      wicket: true,
      dismissalType: 'bowled' as const,
    })),
    { runs: 2, extra: null, wicket: false },
  ]);
  assert.equal(allOut.balls[10].wickets, 10);
  assert.equal(allOut.balls[11].innings, 2);
  assert.equal(allOut.balls[11].target, 5);
  assert.equal(allOut.balls[11].battingTeam, TEAMS[1].name);
  assert.equal(allOut.balls[11].runs, 2);
  assert.equal(allOut.balls[11].seq, 12);
});

test('full match obeys bowler constraints, loops cycles with increasing seq, and matches scorecard totals', () => {
  const rng = seededRng(1337);
  const balls: Ball[] = [];
  let state = start();
  let seq = 1;

  // Run until cycle 2 starts so we verify both innings and cycle transition.
  while (balls.length === 0 || balls[balls.length - 1].cycle < 2) {
    const ball = apply(state, randomOutcome(rng), seq++, rng);
    balls.push(ball);
    state = nextState(state, ball);
    if (balls.length > 600) throw new Error('Match failed to loop within 600 balls');
  }

  // Strictly increasing seq across innings and cycle loop.
  assert.deepEqual(
    balls.map((b) => b.seq),
    Array.from({ length: balls.length }, (_, i) => i + 1),
  );
  assert.equal(balls[balls.length - 1].cycle, 2);
  assert.equal(balls[balls.length - 1].innings, 1);
  assert.equal(balls[balls.length - 1].target, null);

  // Validate cycle 1 scorecard invariants and bowler constraints.
  const cycle1 = balls.filter((b) => b.cycle === 1);
  const sc1 = computeScorecard(cycle1, 'demo');
  assert.equal(sc1.innings.length, 2);

  for (const inn of sc1.innings) {
    const batRuns = inn.batting.reduce((sum, l) => sum + l.runs, 0);
    const bowlRuns = inn.bowling.reduce((sum, l) => sum + l.runs, 0);
    const bowlWickets = inn.bowling.reduce((sum, l) => sum + l.wickets, 0);
    const bowlLegal = inn.bowling.reduce((sum, l) => sum + l.legalBalls, 0);
    const battersOut = inn.batting.filter((l) => l.out).length;

    assert.equal(batRuns + inn.extras.total, inn.total);
    assert.equal(bowlRuns, inn.total);
    assert.equal(bowlWickets, inn.wickets);
    assert.equal(battersOut, inn.wickets);
    assert.equal(bowlLegal, inn.legalBalls);

    for (const bowler of inn.bowling) {
      assert.ok(bowler.legalBalls <= MAX_LEGAL_BALLS_PER_BOWLER);
    }

    // Verify no bowler bowled two consecutive overs.
    const innBalls = cycle1.filter((b) => b.innings === inn.innings);
    const overBowlers = new Map<number, string>();
    for (const b of innBalls) {
      if (!overBowlers.has(b.over)) {
        overBowlers.set(b.over, b.bowler);
      } else {
        assert.equal(overBowlers.get(b.over), b.bowler);
      }
    }
    const overs = [...overBowlers.keys()].sort((a, b) => a - b);
    for (let i = 1; i < overs.length; i += 1) {
      assert.notEqual(overBowlers.get(overs[i]), overBowlers.get(overs[i - 1]));
    }
  }

  // Scorecard over all balls reports only the latest cycle (cycle 2).
  const scLatest = computeScorecard(balls, 'demo');
  assert.equal(scLatest.cycle, 2);
  assert.equal(scLatest.currentInnings, 1);
  assert.equal(scLatest.innings.length, 1);
});

test('scorecard calculates strike rate, economy, fours, sixes, overs, run rate, and target accurately', () => {
  const { balls } = play([
    { runs: 4, extra: null, wicket: false }, // A: 4(1)
    { runs: 6, extra: null, wicket: false }, // A: 10(2)
    { runs: 1, extra: null, wicket: false }, // A: 11(3), swap to B
    { runs: 1, extra: 'wide', wicket: false }, // wide, still B
    { runs: 2, extra: null, wicket: false }, // B: 2(1)
    { runs: 0, extra: null, wicket: true, dismissalType: 'bowled' }, // B out 2(2), C in
  ]);

  const sc = computeScorecard(balls, 'demo');
  assert.equal(sc.total, 14);
  assert.equal(sc.wickets, 1);
  assert.equal(sc.legalBalls, 5);
  assert.equal(sc.overs, '0.5');
  assert.equal(sc.runRate, 16.8);
  assert.equal(sc.target, null);
  assert.deepEqual(sc.extras, { total: 1, wides: 1, noballs: 0 });

  const [a, b, c] = TEAMS[0].players;
  const lineA = sc.batting.find((l) => l.player === a)!;
  const lineB = sc.batting.find((l) => l.player === b)!;
  const lineC = sc.batting.find((l) => l.player === c);
  assert.deepEqual(lineA, {
    player: a,
    runs: 11,
    balls: 3,
    fours: 1,
    sixes: 1,
    strikeRate: 366.67,
    out: false,
    dismissal: null,
  });
  assert.deepEqual(lineB, {
    player: b,
    runs: 2,
    balls: 2,
    fours: 0,
    sixes: 0,
    strikeRate: 100,
    out: true,
    dismissal: 'bowled',
  });
  assert.equal(lineC, undefined);
  assert.equal(sc.striker, c);
  assert.equal(sc.nonStriker, a);

  assert.equal(sc.bowling[0].overs, '0.5');
  assert.equal(sc.bowling[0].runs, 14);
  assert.equal(sc.bowling[0].wickets, 1);
  assert.equal(sc.bowling[0].economy, 16.8);
});

test('deriveStateFromBalls resumes identically after restart', () => {
  const rng = seededRng(99);
  const { balls, state: liveState } = play(Array.from({ length: 37 }, () => randomOutcome(rng)));
  const { state: resumed, lastSeq } = deriveStateFromBalls(balls);

  assert.equal(lastSeq, balls.length);
  assert.deepEqual(resumed, liveState);

  const outcome: Outcome = { runs: 1, extra: null, wicket: false };
  const fromLive = apply(liveState, outcome, lastSeq + 1, () => 0);
  const fromResumed = apply(resumed, outcome, lastSeq + 1, () => 0);
  assert.deepEqual(fromResumed, fromLive);
});

test('old balls without player names do not crash scorecard or state resumption', () => {
  const legacyBalls: Partial<Ball>[] = [
    {
      type: 'ball',
      seq: 1,
      cycle: 1,
      innings: 1,
      legalBalls: 1,
      runs: 4,
      wickets: 0,
      target: null,
      extra: null,
      wicket: false,
      over: 0,
      ball: 1,
      runRate: 24,
    },
    {
      type: 'ball',
      seq: 2,
      cycle: 1,
      innings: 1,
      legalBalls: 1,
      runs: 5,
      wickets: 0,
      target: null,
      extra: 'wide',
      wicket: false,
      over: 0,
      ball: 2,
      runRate: 30,
    },
  ];

  const sc = computeScorecard(legacyBalls, 'demo');
  assert.equal(sc.total, 5);
  assert.equal(sc.overs, '0.1');
  assert.equal(sc.extras.wides, 1);
  assert.deepEqual(sc.batting, []);
  assert.deepEqual(sc.bowling, []);

  const { state, lastSeq } = deriveStateFromBalls(legacyBalls);
  assert.equal(lastSeq, 2);
  const nextBall = apply(state, { runs: 1, extra: null, wicket: false }, lastSeq + 1, () => 0);
  assert.equal(nextBall.seq, 3);
  assert.equal(nextBall.runs, 6);
  assert.equal(nextBall.legalBalls, 2);
  assert.equal(nextBall.striker, TEAMS[0].players[0]);
});
