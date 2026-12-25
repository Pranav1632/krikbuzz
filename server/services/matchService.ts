import { query } from '../db';
import type { MatchState, PredictionWindow } from '../domain/cricket';
import {
  calcRunRate,
  matchSituation,
  predictionWindow,
  scoreOf,
} from '../domain/cricket';
import { ApiError } from '../http';
import type { BallRow, WireBall } from './ballMapper';
import { serializeBallRow } from './ballMapper';
import { listSummaries, type SummaryDTO } from './summaryService';

export interface PredictionWindowDTO extends PredictionWindow {
  cycle: number;
}

export interface MatchSummary {
  id: string;
  name: string;
  teams: { a: string; b: string };
  status: 'live';
  cycle: number;
  innings: number;
  score: { runs: number; wickets: number; overs: string; legalBalls: number; runRate: number };
  prediction: PredictionWindowDTO;
  lastSeq: number;
  lastBallAt: string | null;
  /** Chase situation + players at the crease (live-updated). */
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number;
  requiredRate: number | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  lastWicket: string | null;
}

export interface MatchDetail extends MatchSummary {
  state: MatchState;
  recentBalls: WireBall[];
  summaries: SummaryDTO[];
}

interface MatchRow {
  match_id: string;
  name: string;
  team_a: string;
  team_b: string;
  overs_per_innings: number;
  cycle: number;
  state: MatchState;
  last_seq: string | number;
  last_ball_at: Date | string | null;
}

const MATCH_SELECT = `
  SELECT ms.match_id, ms.cycle, ms.state, ms.last_seq,
         m.name, m.team_a, m.team_b, m.overs_per_innings,
         (SELECT b.created_at FROM balls b
          WHERE b.match_id = ms.match_id
          ORDER BY b.seq DESC LIMIT 1) AS last_ball_at
  FROM match_state ms
  JOIN matches m ON m.id = ms.match_id
`;

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toSummary(row: MatchRow): MatchSummary {
  const state = row.state;
  const window = predictionWindow(state);
  const situation = matchSituation(state);
  return {
    id: row.match_id,
    name: row.name,
    teams: { a: row.team_a, b: row.team_b },
    status: 'live',
    cycle: Number(row.cycle),
    innings: state.innings,
    score: scoreOf(state),
    prediction: {
      open: window.open,
      innings: window.innings,
      over: window.over,
      cycle: Number(row.cycle),
    },
    lastSeq: Number(row.last_seq),
    lastBallAt: toIsoOrNull(row.last_ball_at),
    target: situation.target,
    runsNeeded: situation.runsNeeded,
    ballsRemaining: situation.ballsRemaining,
    requiredRate: situation.requiredRate,
    striker: state.striker,
    nonStriker: state.nonStriker,
    bowler: state.bowler,
    lastWicket: state.lastWicket,
  };
}

export async function getMatchRow(matchId: string): Promise<(MatchRow & { last_ball_at: Date | string | null }) | null> {
  const result = await query<MatchRow>(`${MATCH_SELECT} WHERE ms.match_id = $1`, [matchId]);
  return result.rows[0] ?? null;
}

export async function matchExists(matchId: string): Promise<boolean> {
  const result = await query(`SELECT 1 FROM matches WHERE id = $1`, [matchId]);
  return (result.rowCount ?? 0) > 0;
}

export async function listMatchSummaries(): Promise<MatchSummary[]> {
  const result = await query<MatchRow>(`${MATCH_SELECT} ORDER BY m.created_at ASC, m.id ASC`);
  return result.rows.map(toSummary);
}

export async function getMatchSummary(matchId: string): Promise<MatchSummary> {
  const row = await getMatchRow(matchId);
  if (!row) {
    throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
  }
  return toSummary(row);
}

export async function getMatchDetail(matchId: string): Promise<MatchDetail> {
  const row = await getMatchRow(matchId);
  if (!row) {
    throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
  }
  const [recentBalls, summaries] = await Promise.all([
    getLastBalls(matchId, 18),
    listSummaries(matchId, 6),
  ]);
  return {
    ...toSummary(row),
    state: row.state,
    recentBalls,
    summaries,
  };
}

export async function getLastBalls(matchId: string, limit = 18): Promise<WireBall[]> {
  const result = await query<BallRow>(
    `SELECT * FROM (
       SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT $2
     ) recent ORDER BY seq ASC`,
    [matchId, limit],
  );
  return result.rows.map(serializeBallRow);
}

export async function getBallsSince(matchId: string, since: number, limit = 500): Promise<WireBall[]> {
  const safeLimit = Math.min(1000, Math.max(1, limit));
  const result = await query<BallRow>(
    `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
    [matchId, since, safeLimit],
  );
  return result.rows.map(serializeBallRow);
}

/** Ordered replay used by the WS hub: pages through every retained ball with seq > since. */
export async function getBallsSinceAll(matchId: string, since: number): Promise<WireBall[]> {
  const pageSize = 1000;
  const all: WireBall[] = [];
  let cursor = since;
  for (let page = 0; page < 20; page += 1) {
    const rows = await query<BallRow>(
      `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
      [matchId, cursor, pageSize],
    );
    const mapped = rows.rows.map(serializeBallRow);
    all.push(...mapped);
    if (mapped.length < pageSize) break;
    cursor = mapped[mapped.length - 1].seq;
  }
  return all;
}

export async function getMatchCurrentSeq(matchId: string): Promise<number | null> {
  const result = await query<{ last_seq: string | number }>(
    `SELECT last_seq FROM match_state WHERE match_id = $1`,
    [matchId],
  );
  const row = result.rows[0];
  return row ? Number(row.last_seq) : null;
}

export async function getLastBallCreatedAt(matchId: string): Promise<Date | null> {
  const result = await query<{ created_at: Date }>(
    `SELECT created_at FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1`,
    [matchId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
}
