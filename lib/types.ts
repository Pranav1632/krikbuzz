// Shared client-side types (mirror the REST/WS payloads; no server imports).

export type Bucket = '0-5' | '6-10' | '11+';
export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye' | null;
export type WicketType = 'bowled' | 'caught' | 'lbw' | 'stumped';
export type UserRole = 'fan' | 'admin';

export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  overs: string;
  legalBalls: number;
  runRate: number;
}

export interface WireBall {
  type: 'ball';
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  legalBallNo: number;
  runs: number;
  batRuns: number;
  extraRuns: number;
  extraType: ExtraType;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: WicketType | null;
  dismissed: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  score: ScoreSnapshot;
  commentary: string | null;
  commentarySource: string | null;
  createdAt: string;
  /** Live WS frames only: server publish time (epoch ms). Absent on REST/replay. */
  publishedAt?: number;
}

export interface PredictionWindowDTO {
  open: boolean;
  innings: 1 | 2 | null;
  over: number | null;
  cycle: number;
}

export interface MatchSummary {
  id: string;
  name: string;
  teams: { a: string; b: string };
  status: 'live';
  cycle: number;
  innings: number;
  score: ScoreSnapshot;
  prediction: PredictionWindowDTO;
  lastSeq: number;
  lastBallAt: string | null;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number;
  requiredRate: number | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  lastWicket: string | null;
}

export interface SummaryView {
  id?: number;
  cycle: number;
  innings: number;
  summary: string;
  highlights: string[];
  source: 'ai' | 'fallback' | null;
  createdAt?: string | null;
}

export interface MatchDetailPayload extends MatchSummary {
  recentBalls: WireBall[];
  summaries: Array<{
    id: number;
    cycle: number;
    innings: number;
    summary: string | null;
    highlights: string[];
    source: 'ai' | 'fallback' | null;
    createdAt: string;
  }>;
}

export interface LeaderboardEntry {
  rank: number | null;
  userId: string;
  name: string;
  points: number;
  exact: number;
  near: number;
  scored: number;
}

export interface LeaderboardResponse {
  leaderboard: LeaderboardEntry[];
  me?: LeaderboardEntry;
}

export interface ChatMessage {
  id: number;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
  pending?: boolean;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthState {
  token: string;
  user: AuthUser;
}

export interface MyPrediction {
  id: number;
  cycle: number;
  innings: number;
  over: number;
  bucket: Bucket;
  status: string;
  runs: number | null;
  points: number | null;
  createdAt: string;
  scoredAt: string | null;
}

export interface PredictionResultEvent {
  type: 'prediction_result';
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  runs: number;
  bucket: Bucket;
  results: Array<{ userId: string; points: number; bucket: Bucket }>;
  receivedAt: number;
}

export interface PredictionWindowEvent {
  type: 'prediction_window';
  matchId: string;
  cycle: number;
  innings: 1 | 2 | null;
  over: number | null;
  open: boolean;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number;
  requiredRate: number | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  lastWicket: string | null;
}

export interface SummaryEvent {
  type: 'innings_summary';
  matchId: string;
  cycle: number;
  innings: number;
  summary: string;
  highlights: string[];
  source: 'ai' | 'fallback' | null;
}

export interface CommentaryEvent {
  type: 'commentary';
  seq: number;
  matchId: string;
  text: string;
  source: 'ai' | 'fallback' | null;
}

export interface ChatEvent {
  type: 'chat';
  matchId: string;
  message: ChatMessage;
}

export interface PresenceEvent {
  type: 'presence';
  total: number;
  rooms: Array<{ matchId: string; clients: number }>;
}

export interface HelloEvent {
  type: 'hello';
  instance: string;
  matchId: string;
  seq: number;
  since: number;
}

export interface PongEvent {
  type: 'pong';
  t: number | null;
  serverTime: number;
}
