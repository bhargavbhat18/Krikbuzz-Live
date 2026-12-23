export type ExtraType = 'wide' | 'noball';
export type DismissalType = 'bowled' | 'caught' | 'lbw';
export type Role = 'fan' | 'admin';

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
  battingTeam?: string;
  bowlingTeam?: string;
  striker?: string;
  nonStriker?: string;
  bowler?: string;
  runsOffBat?: number;
  extraRuns?: number;
  extraType?: ExtraType | null;
  dismissalType?: DismissalType | null;
  playerOut?: string | null;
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

export type PublicUser = {
  id: number;
  name: string;
  email: string;
  role: Role;
};

export type AuthResponse = {
  token: string;
  user: PublicUser;
};

export type PredictionBucket = '0-5' | '6-10' | '11+';
export type PredictionStatus = 'pending' | 'scored' | 'void';

export type OpenOverTarget = {
  cycle: number;
  innings: 1 | 2;
  over: number;
};

export type PredictionRecord = {
  id: number;
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  actualRuns: number | null;
  points: number | null;
};

export type PredictionsResponse = {
  openOver: OpenOverTarget;
  myPredictions: PredictionRecord[];
};

export type LeaderboardEntry = {
  rank: number;
  name: string;
  points: number;
};

export type LeaderboardResponse = {
  matchId: string;
  leaderboard: LeaderboardEntry[];
};

export type ChatMessage = {
  type: 'chat';
  id: number;
  matchId: string;
  user: string;
  text: string;
  createdAt: string;
};

export type CommentaryMessage = {
  type: 'commentary';
  matchId: string;
  seq: number;
  line: string;
  source: 'ai' | 'template';
};

export type SummaryMessage = {
  type: 'summary';
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  summary: string;
  highlights: [string, string, string];
  source: 'ai' | 'template';
  createdAt: string;
};
