export type ExtraType = 'wide' | 'noball';
export type DismissalType = 'bowled' | 'caught' | 'lbw';

export type Team = {
  id: string;
  name: string;
  players: readonly string[];
  bowlers: readonly string[];
};

export const MAX_OVERS_PER_INNINGS = 20;
export const MAX_LEGAL_BALLS = MAX_OVERS_PER_INNINGS * 6; // 120
export const MAX_OVERS_PER_BOWLER = 4;
export const MAX_LEGAL_BALLS_PER_BOWLER = MAX_OVERS_PER_BOWLER * 6; // 24

export const TEAMS: readonly [Team, Team] = [
  {
    id: 'comets',
    name: 'Mumbai Comets',
    players: [
      'Rohan Verma',
      'Karan Mehta',
      'Arjun Nair',
      'Dev Kapoor',
      'Sahil Joshi',
      'Vikram Rao',
      'Nikhil Iyer',
      'Kabir Sharma',
      'Pranav Kulkarni',
      'Aman Gill',
      'Tejas Patel',
    ],
    bowlers: [
      'Vikram Rao',
      'Nikhil Iyer',
      'Kabir Sharma',
      'Pranav Kulkarni',
      'Aman Gill',
      'Tejas Patel',
    ],
  },
  {
    id: 'pulse',
    name: 'Bengaluru Pulse',
    players: [
      'Aarav Menon',
      'Siddharth Rao',
      'Ishaan Deshmukh',
      'Varun Reddy',
      'Harsh Bhat',
      'Neeraj Shetty',
      'Ritesh Das',
      'Ankit Tiwari',
      'Kunal Sinha',
      'Deepak Gowda',
      'Mohit Chauhan',
    ],
    bowlers: [
      'Neeraj Shetty',
      'Ritesh Das',
      'Ankit Tiwari',
      'Kunal Sinha',
      'Deepak Gowda',
      'Mohit Chauhan',
    ],
  },
] as const;

export const DISMISSAL_TYPES: readonly DismissalType[] = ['bowled', 'caught', 'lbw'] as const;

export function teamsForInnings(innings: number): { battingTeam: Team; bowlingTeam: Team } {
  return innings === 1
    ? { battingTeam: TEAMS[0], bowlingTeam: TEAMS[1] }
    : { battingTeam: TEAMS[1], bowlingTeam: TEAMS[0] };
}

export type State = {
  cycle: number;
  innings: number;
  legalBalls: number;
  runs: number;
  wickets: number;
  target: number | null;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  nextBatterIndex: number;
  currentBowler: string | null;
  lastBowler: string | null;
  bowlerLegalBalls: Record<string, number>;
};

export type Outcome = {
  runs: number;
  extra: ExtraType | null;
  wicket: boolean;
  runsOffBat?: number;
  extraRuns?: number;
  extraType?: ExtraType | null;
  dismissalType?: DismissalType | null;
};

export type Ball = {
  type: 'ball';
  seq: number;
  cycle: number;
  innings: number;
  legalBalls: number;
  runs: number;
  wickets: number;
  target: number | null;
  extra: ExtraType | null;
  wicket: boolean;
  over: number;
  ball: number;
  runRate: number;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  runsOffBat: number;
  extraRuns: number;
  extraType: ExtraType | null;
  dismissalType: DismissalType | null;
  playerOut: string | null;
};

export type BattingLine = {
  player: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: DismissalType | null;
};

export type BowlingLine = {
  player: string;
  overs: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  economy: number;
};

export type ExtrasBreakdown = {
  total: number;
  wides: number;
  noballs: number;
};

export type InningsScorecard = {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  total: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  extras: ExtrasBreakdown;
  striker: string | null;
  nonStriker: string | null;
  bowler: string | null;
  batting: BattingLine[];
  bowling: BowlingLine[];
};

export type MatchScorecard = {
  matchId: string;
  cycle: number;
  currentInnings: number;
  innings: InningsScorecard[];
  battingTeam: string;
  bowlingTeam: string;
  batting: BattingLine[];
  bowling: BowlingLine[];
  extras: ExtrasBreakdown;
  total: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  striker: string | null;
  nonStriker: string | null;
  bowler: string | null;
};

export const formatOvers = (legalBalls: number): string =>
  `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

const round2 = (n: number): number => Number(n.toFixed(2));

export function start(cycle = 1, innings = 1, target: number | null = null): State {
  const { battingTeam, bowlingTeam } = teamsForInnings(innings);
  return {
    cycle,
    innings,
    legalBalls: 0,
    runs: 0,
    wickets: 0,
    target,
    battingTeam: battingTeam.name,
    bowlingTeam: bowlingTeam.name,
    striker: battingTeam.players[0],
    nonStriker: battingTeam.players[1],
    nextBatterIndex: 2,
    currentBowler: null,
    lastBowler: null,
    bowlerLegalBalls: {},
  };
}

export function randomOutcome(r = Math.random): Outcome {
  const x = r();
  if (x < 0.04) {
    return {
      runs: 1,
      extra: 'wide',
      wicket: false,
      runsOffBat: 0,
      extraRuns: 1,
      extraType: 'wide',
      dismissalType: null,
    };
  }
  if (x < 0.06) {
    return {
      runs: 1,
      extra: 'noball',
      wicket: false,
      runsOffBat: 0,
      extraRuns: 1,
      extraType: 'noball',
      dismissalType: null,
    };
  }
  if (x < 0.11) {
    const dismissalType = DISMISSAL_TYPES[Math.floor(r() * DISMISSAL_TYPES.length)];
    return {
      runs: 0,
      extra: null,
      wicket: true,
      runsOffBat: 0,
      extraRuns: 0,
      extraType: null,
      dismissalType,
    };
  }
  const runsOffBat = [0, 0, 0, 1, 1, 1, 2, 3, 4, 6][Math.floor(r() * 10)];
  return {
    runs: runsOffBat,
    extra: null,
    wicket: false,
    runsOffBat,
    extraRuns: 0,
    extraType: null,
    dismissalType: null,
  };
}

export const isOver = (s: Pick<State, 'legalBalls' | 'wickets' | 'target' | 'runs'>): boolean =>
  s.legalBalls >= MAX_LEGAL_BALLS ||
  s.wickets >= 10 ||
  (s.target !== null && s.runs >= s.target);

function normalizeOutcome(o: Outcome) {
  const extraType: ExtraType | null = o.extraType ?? o.extra ?? null;
  const extraRuns =
    o.extraRuns ??
    (extraType === 'wide' ? Math.max(1, o.runs) : extraType === 'noball' ? 1 : 0);
  const runsOffBat =
    o.runsOffBat ??
    (extraType === 'wide'
      ? 0
      : extraType === 'noball'
        ? Math.max(0, o.runs - extraRuns)
        : o.runs);
  const totalBallRuns = runsOffBat + extraRuns;
  const wicket = Boolean(o.wicket);
  const dismissalType: DismissalType | null = wicket ? (o.dismissalType ?? 'bowled') : null;
  return { extraType, extraRuns, runsOffBat, totalBallRuns, wicket, dismissalType };
}

export function pickBowler(state: State, r = Math.random): string {
  if (state.currentBowler !== null) return state.currentBowler;
  const { bowlingTeam } = teamsForInnings(state.innings);
  const eligible = bowlingTeam.bowlers.filter(
    (name) =>
      name !== state.lastBowler && (state.bowlerLegalBalls[name] ?? 0) < MAX_LEGAL_BALLS_PER_BOWLER,
  );
  if (eligible.length === 0) {
    throw new Error(`No eligible bowler available for ${bowlingTeam.name}`);
  }
  const minBalls = Math.min(...eligible.map((name) => state.bowlerLegalBalls[name] ?? 0));
  const candidates = eligible.filter((name) => (state.bowlerLegalBalls[name] ?? 0) === minBalls);
  return candidates[Math.floor(r() * candidates.length)];
}

function advanceStateFromBall(prev: State, ball: Partial<Ball> & Pick<Ball, 'cycle' | 'innings' | 'legalBalls' | 'runs' | 'wickets' | 'target'>): State {
  let s = prev;
  if (ball.cycle !== s.cycle || ball.innings !== s.innings) {
    s = start(ball.cycle, ball.innings, ball.target ?? null);
  }

  const hasPlayers =
    typeof ball.striker === 'string' &&
    ball.striker.length > 0 &&
    typeof ball.nonStriker === 'string' &&
    ball.nonStriker.length > 0 &&
    typeof ball.bowler === 'string' &&
    ball.bowler.length > 0;

  if (!hasPlayers) {
    // Graceful fallback for legacy balls stored without player metadata.
    return {
      ...s,
      cycle: ball.cycle,
      innings: ball.innings,
      legalBalls: ball.legalBalls,
      runs: ball.runs,
      wickets: ball.wickets,
      target: ball.target ?? null,
      nextBatterIndex: Math.max(s.nextBatterIndex, Math.min(11, ball.wickets + 2)),
    };
  }

  const { battingTeam, bowlingTeam } = teamsForInnings(ball.innings);
  const extraType: ExtraType | null = ball.extraType ?? ball.extra ?? null;
  const isLegal = extraType === null;
  const extraRuns =
    typeof ball.extraRuns === 'number'
      ? ball.extraRuns
      : extraType === 'wide' || extraType === 'noball'
        ? 1
        : 0;
  const runsOffBat =
    typeof ball.runsOffBat === 'number'
      ? ball.runsOffBat
      : Math.max(0, ball.runs - s.runs - extraRuns);

  let striker = ball.striker!;
  let nonStriker = ball.nonStriker!;
  let nextBatterIndex = s.nextBatterIndex;
  const bowler = ball.bowler!;
  const bowlerLegalBalls = {
    ...s.bowlerLegalBalls,
    [bowler]: (s.bowlerLegalBalls[bowler] ?? 0) + (isLegal ? 1 : 0),
  };

  // Swap strike on odd running runs (standard 1-run wide has 0 running runs).
  const runningRuns = extraType === 'wide' ? Math.max(0, extraRuns - 1) : runsOffBat;
  if (runningRuns % 2 === 1) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  // On a wicket (no run-outs in our model), the new batter replaces the dismissed striker.
  if (ball.wicket && ball.wickets < 10) {
    if (ball.playerOut === nonStriker) {
      nonStriker = battingTeam.players[nextBatterIndex] ?? nonStriker;
    } else {
      striker = battingTeam.players[nextBatterIndex] ?? striker;
    }
    nextBatterIndex = Math.min(battingTeam.players.length, nextBatterIndex + 1);
  }

  // At the end of a completed over (6th legal ball), strike swaps and a new bowler starts next over.
  const overCompleted = isLegal && ball.legalBalls % 6 === 0;
  let currentBowler: string | null = bowler;
  let lastBowler = s.lastBowler;
  if (overCompleted) {
    [striker, nonStriker] = [nonStriker, striker];
    lastBowler = bowler;
    currentBowler = null;
  }

  return {
    cycle: ball.cycle,
    innings: ball.innings,
    legalBalls: ball.legalBalls,
    runs: ball.runs,
    wickets: ball.wickets,
    target: ball.target ?? null,
    battingTeam: typeof ball.battingTeam === 'string' ? ball.battingTeam : battingTeam.name,
    bowlingTeam: typeof ball.bowlingTeam === 'string' ? ball.bowlingTeam : bowlingTeam.name,
    striker,
    nonStriker,
    nextBatterIndex,
    currentBowler,
    lastBowler,
    bowlerLegalBalls,
  };
}

export function apply(prev: State, o: Outcome, seq: number, r = Math.random): Ball {
  let s = prev;
  if (isOver(s)) {
    s = s.innings === 1 ? start(s.cycle, 2, s.runs + 1) : start(s.cycle + 1, 1, null);
  }
  const { extraType, extraRuns, runsOffBat, totalBallRuns, wicket, dismissalType } =
    normalizeOutcome(o);
  const bowler = pickBowler(s, r);
  const isLegal = extraType === null;
  const legalBalls = s.legalBalls + (isLegal ? 1 : 0);
  const runs = s.runs + totalBallRuns;
  const wickets = s.wickets + (wicket ? 1 : 0);

  return {
    type: 'ball',
    seq,
    cycle: s.cycle,
    innings: s.innings,
    target: s.target,
    extra: extraType,
    wicket,
    legalBalls,
    runs,
    wickets,
    over: Math.floor(s.legalBalls / 6),
    ball: (s.legalBalls % 6) + 1,
    runRate: legalBalls ? round2((runs * 6) / legalBalls) : 0,
    battingTeam: s.battingTeam,
    bowlingTeam: s.bowlingTeam,
    striker: s.striker,
    nonStriker: s.nonStriker,
    bowler,
    runsOffBat,
    extraRuns,
    extraType,
    dismissalType,
    playerOut: wicket ? s.striker : null,
  };
}

export function nextState(prev: State, ball: Ball): State {
  return advanceStateFromBall(prev, ball);
}

export function deriveStateFromBalls(balls: readonly Partial<Ball>[]): { state: State; lastSeq: number } {
  const ordered = [...balls]
    .filter((b): b is Partial<Ball> & { seq: number; cycle: number; innings: number; legalBalls: number; runs: number; wickets: number } =>
      typeof b?.seq === 'number' &&
      typeof b?.cycle === 'number' &&
      typeof b?.innings === 'number' &&
      typeof b?.legalBalls === 'number' &&
      typeof b?.runs === 'number' &&
      typeof b?.wickets === 'number',
    )
    .sort((a, b) => a.seq - b.seq);

  if (ordered.length === 0) {
    return { state: start(1, 1, null), lastSeq: 0 };
  }

  const lastSeq = ordered[ordered.length - 1].seq;
  const latestCycle = ordered[ordered.length - 1].cycle;
  const cycleBalls = ordered.filter((b) => b.cycle === latestCycle);
  let state = start(latestCycle, cycleBalls[0].innings, cycleBalls[0].target ?? null);

  for (const ball of cycleBalls) {
    state = advanceStateFromBall(state, { ...ball, target: ball.target ?? null });
  }
  return { state, lastSeq };
}

function emptyInningsScorecard(inningsNum: number, target: number | null = null): InningsScorecard {
  const { battingTeam, bowlingTeam } = teamsForInnings(inningsNum);
  return {
    innings: inningsNum,
    battingTeam: battingTeam.name,
    bowlingTeam: bowlingTeam.name,
    total: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    target,
    extras: { total: 0, wides: 0, noballs: 0 },
    striker: battingTeam.players[0],
    nonStriker: battingTeam.players[1],
    bowler: null,
    batting: [],
    bowling: [],
  };
}

function computeInningsScorecard(
  inningsNum: number,
  balls: readonly (Partial<Ball> & { seq: number })[],
): InningsScorecard {
  const sorted = [...balls].sort((a, b) => a.seq - b.seq);
  const { battingTeam: defaultBat, bowlingTeam: defaultBowl } = teamsForInnings(inningsNum);
  const battingMap = new Map<string, BattingLine>();
  const bowlingMap = new Map<string, BowlingLine>();

  const ensureBatter = (name: string): BattingLine => {
    let line = battingMap.get(name);
    if (!line) {
      line = {
        player: name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        out: false,
        dismissal: null,
      };
      battingMap.set(name, line);
    }
    return line;
  };

  const ensureBowler = (name: string): BowlingLine => {
    let line = bowlingMap.get(name);
    if (!line) {
      line = { player: name, overs: '0.0', legalBalls: 0, runs: 0, wickets: 0, economy: 0 };
      bowlingMap.set(name, line);
    }
    return line;
  };

  let prevRuns = 0;
  let total = 0;
  let wickets = 0;
  let legalBalls = 0;
  let target: number | null = null;
  let battingTeam = defaultBat.name;
  let bowlingTeam = defaultBowl.name;
  const extras: ExtrasBreakdown = { total: 0, wides: 0, noballs: 0 };
  let lastBowlerName: string | null = null;
  let simState = start(sorted[0]?.cycle ?? 1, inningsNum, sorted[0]?.target ?? null);

  for (const ball of sorted) {
    if (typeof ball.battingTeam === 'string' && ball.battingTeam.length > 0) {
      battingTeam = ball.battingTeam;
    }
    if (typeof ball.bowlingTeam === 'string' && ball.bowlingTeam.length > 0) {
      bowlingTeam = ball.bowlingTeam;
    }
    if (ball.target !== undefined) {
      target = ball.target;
    }

    const extraType: ExtraType | null = ball.extraType ?? ball.extra ?? null;
    const isLegal = extraType === null;
    const ballTotalFromDiff = typeof ball.runs === 'number' ? Math.max(0, ball.runs - prevRuns) : 0;
    const extraRuns =
      typeof ball.extraRuns === 'number'
        ? ball.extraRuns
        : extraType === 'wide' || extraType === 'noball'
          ? Math.max(1, ballTotalFromDiff)
          : 0;
    const runsOffBat =
      typeof ball.runsOffBat === 'number'
        ? ball.runsOffBat
        : Math.max(0, ballTotalFromDiff - extraRuns);
    const ballRuns = runsOffBat + extraRuns;

    if (typeof ball.runs === 'number') {
      prevRuns = ball.runs;
      total = ball.runs;
    } else {
      prevRuns += ballRuns;
      total += ballRuns;
    }
    if (typeof ball.legalBalls === 'number') {
      legalBalls = ball.legalBalls;
    } else if (isLegal) {
      legalBalls += 1;
    }
    if (typeof ball.wickets === 'number') {
      wickets = ball.wickets;
    } else if (ball.wicket) {
      wickets += 1;
    }

    extras.total += extraRuns;
    if (extraType === 'wide') extras.wides += extraRuns;
    if (extraType === 'noball') extras.noballs += extraRuns;

    if (typeof ball.striker === 'string' && ball.striker.length > 0) {
      const strikerLine = ensureBatter(ball.striker);
      if (extraType !== 'wide') {
        strikerLine.balls += 1;
      }
      strikerLine.runs += runsOffBat;
      if (runsOffBat === 4) strikerLine.fours += 1;
      if (runsOffBat === 6) strikerLine.sixes += 1;
      strikerLine.strikeRate = strikerLine.balls
        ? round2((strikerLine.runs * 100) / strikerLine.balls)
        : 0;
    }

    if (typeof ball.nonStriker === 'string' && ball.nonStriker.length > 0) {
      ensureBatter(ball.nonStriker);
    }

    if (ball.wicket) {
      const outName =
        typeof ball.playerOut === 'string' && ball.playerOut.length > 0
          ? ball.playerOut
          : typeof ball.striker === 'string' && ball.striker.length > 0
            ? ball.striker
            : null;
      if (outName) {
        const outLine = ensureBatter(outName);
        outLine.out = true;
        outLine.dismissal = ball.dismissalType ?? 'bowled';
      }
    }

    if (typeof ball.bowler === 'string' && ball.bowler.length > 0) {
      lastBowlerName = ball.bowler;
      const bowlerLine = ensureBowler(ball.bowler);
      if (isLegal) bowlerLine.legalBalls += 1;
      bowlerLine.runs += ballRuns;
      if (ball.wicket) bowlerLine.wickets += 1;
      bowlerLine.overs = formatOvers(bowlerLine.legalBalls);
      bowlerLine.economy = bowlerLine.legalBalls
        ? round2((bowlerLine.runs * 6) / bowlerLine.legalBalls)
        : 0;
    }

    if (
      typeof ball.cycle === 'number' &&
      typeof ball.innings === 'number' &&
      typeof ball.legalBalls === 'number' &&
      typeof ball.runs === 'number' &&
      typeof ball.wickets === 'number'
    ) {
      simState = advanceStateFromBall(simState, {
        ...ball,
        cycle: ball.cycle,
        innings: ball.innings,
        legalBalls: ball.legalBalls,
        runs: ball.runs,
        wickets: ball.wickets,
        target: ball.target ?? null,
      });
    }
  }

  const hasAnyPlayerData = battingMap.size > 0 || bowlingMap.size > 0;

  return {
    innings: inningsNum,
    battingTeam,
    bowlingTeam,
    total,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: legalBalls ? round2((total * 6) / legalBalls) : 0,
    target,
    extras,
    striker: hasAnyPlayerData ? simState.striker : null,
    nonStriker: hasAnyPlayerData ? simState.nonStriker : null,
    bowler: hasAnyPlayerData ? (simState.currentBowler ?? lastBowlerName) : null,
    batting: [...battingMap.values()],
    bowling: [...bowlingMap.values()],
  };
}

/**
 * Pure function that computes the full scorecard for the latest match cycle
 * directly from stored balls. Safely handles legacy balls without player metadata.
 */
export function computeScorecard(
  balls: readonly Partial<Ball>[],
  matchId = 'demo',
): MatchScorecard {
  const valid = balls
    .filter((b): b is Partial<Ball> & { seq: number } => typeof b?.seq === 'number')
    .sort((a, b) => a.seq - b.seq);

  if (valid.length === 0) {
    const empty = emptyInningsScorecard(1, null);
    return {
      matchId,
      cycle: 1,
      currentInnings: 1,
      innings: [empty],
      battingTeam: empty.battingTeam,
      bowlingTeam: empty.bowlingTeam,
      batting: empty.batting,
      bowling: empty.bowling,
      extras: empty.extras,
      total: empty.total,
      wickets: empty.wickets,
      legalBalls: empty.legalBalls,
      overs: empty.overs,
      runRate: empty.runRate,
      target: empty.target,
      striker: empty.striker,
      nonStriker: empty.nonStriker,
      bowler: empty.bowler,
    };
  }

  const latestCycle = valid.reduce(
    (max, b) => (typeof b.cycle === 'number' && b.cycle > max ? b.cycle : max),
    1,
  );
  const cycleBalls = valid.filter((b) => (b.cycle ?? 1) === latestCycle);
  const byInnings = new Map<number, (Partial<Ball> & { seq: number })[]>();
  for (const ball of cycleBalls) {
    const inn = typeof ball.innings === 'number' ? ball.innings : 1;
    const list = byInnings.get(inn) ?? [];
    list.push(ball);
    byInnings.set(inn, list);
  }

  const inningsList = [...byInnings.keys()]
    .sort((a, b) => a - b)
    .map((inn) => computeInningsScorecard(inn, byInnings.get(inn)!));

  const current = inningsList[inningsList.length - 1];

  return {
    matchId,
    cycle: latestCycle,
    currentInnings: current.innings,
    innings: inningsList,
    battingTeam: current.battingTeam,
    bowlingTeam: current.bowlingTeam,
    batting: current.batting,
    bowling: current.bowling,
    extras: current.extras,
    total: current.total,
    wickets: current.wickets,
    legalBalls: current.legalBalls,
    overs: current.overs,
    runRate: current.runRate,
    target: current.target,
    striker: current.striker,
    nonStriker: current.nonStriker,
    bowler: current.bowler,
  };
}
