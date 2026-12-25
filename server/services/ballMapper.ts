import type { ExtraType, WicketType } from '../domain/cricket';
import { calcRunRate, oversString } from '../domain/cricket';

/** Raw row shape returned by `SELECT * FROM balls`. */
export interface BallRow {
  id: number | string;
  match_id: string;
  seq: number | string;
  cycle: number;
  innings: number;
  over: number;
  ball_in_over: number;
  legal_ball_no: number;
  batter: string | null;
  non_striker: string | null;
  bowler: string | null;
  runs: number;
  bat_runs: number;
  extra_runs: number;
  extra_type: string | null;
  is_legal: boolean;
  is_wicket: boolean;
  wicket_type: string | null;
  dismissed: string | null;
  score_runs: number;
  score_wickets: number;
  legal_balls: number;
  commentary: string | null;
  commentary_source: string | null;
  created_at: Date | string;
}

/** Flat ball object used both on the WebSocket feed and in REST `/balls` responses. */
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
  score: {
    runs: number;
    wickets: number;
    overs: string;
    legalBalls: number;
    runRate: number;
  };
  commentary: string | null;
  commentarySource: string | null;
  createdAt: string;
}

function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export function serializeBallRow(row: BallRow): WireBall {
  const scoreRuns = Number(row.score_runs);
  const legalBalls = Number(row.legal_balls);
  return {
    type: 'ball',
    seq: Number(row.seq),
    cycle: Number(row.cycle),
    innings: Number(row.innings),
    over: Number(row.over),
    ballInOver: Number(row.ball_in_over),
    legalBallNo: Number(row.legal_ball_no),
    runs: Number(row.runs),
    batRuns: Number(row.bat_runs),
    extraRuns: Number(row.extra_runs),
    extraType: (row.extra_type as ExtraType) ?? null,
    isLegal: Boolean(row.is_legal),
    isWicket: Boolean(row.is_wicket),
    wicketType: (row.wicket_type as WicketType | null) ?? null,
    dismissed: row.dismissed ?? null,
    batter: row.batter ?? '',
    nonStriker: row.non_striker ?? '',
    bowler: row.bowler ?? '',
    score: {
      runs: scoreRuns,
      wickets: Number(row.score_wickets),
      overs: oversString(legalBalls),
      legalBalls,
      runRate: calcRunRate(scoreRuns, legalBalls),
    },
    commentary: row.commentary ?? null,
    commentarySource: row.commentary_source ?? null,
    createdAt: toIso(row.created_at),
  };
}
