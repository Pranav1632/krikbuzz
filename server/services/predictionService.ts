import { withTransaction } from '../db';
import { query } from '../db';
import type { Bucket, MatchState } from '../domain/cricket';
import { BUCKETS, predictionWindow } from '../domain/cricket';
import { ApiError } from '../http';

export interface PredictionDTO {
  id: number;
  innings: number;
  over: number;
  bucket: Bucket;
  status: string;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exact: number;
  near: number;
  scored: number;
}

export interface MyLeaderboardEntry {
  rank: number | null;
  userId: string;
  name: string;
  points: number;
  exact: number;
  near: number;
  scored: number;
}

interface PredictionRow {
  id: number | string;
  innings: number;
  over: number;
  bucket: Bucket;
  status: string;
  created_at: Date | string;
}

interface LeaderboardRow {
  rank: number;
  user_id: string;
  name: string;
  points: number;
  exact_hits: number;
  near_hits: number;
  scored_count: number;
}

/**
 * Places a prediction for the currently open window.
 * Serialized against balls through the match_state row lock:
 *  - FOR SHARE waits for any in-flight ball transaction;
 *  - the window check rejects anything not currently open (409 PREDICTION_LOCKED);
 *  - UNIQUE(user_id, match_id, cycle, innings, over) makes double predictions impossible.
 */
export async function submitPrediction(
  userId: string,
  matchId: string,
  input: { innings: number; over: number; bucket: Bucket },
): Promise<PredictionDTO> {
  return withTransaction(async (client) => {
    const stateResult = await client.query<{ state: MatchState; cycle: number }>(
      `SELECT state, cycle FROM match_state WHERE match_id = $1 FOR SHARE`,
      [matchId],
    );
    const row = stateResult.rows[0];
    if (!row) {
      throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
    }

    const window = predictionWindow(row.state);
    if (!window.open || window.innings !== input.innings || window.over !== input.over) {
      throw new ApiError(
        409,
        'PREDICTION_LOCKED',
        window.open
          ? `Predictions are open for innings ${window.innings}, over ${(window.over ?? 0) + 1}.`
          : 'Predictions are locked for this over.',
        { details: { window: { ...window, cycle: Number(row.cycle) } } },
      );
    }

    const inserted = await client.query<PredictionRow>(
      `INSERT INTO predictions (user_id, match_id, cycle, innings, over, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, match_id, cycle, innings, over) DO NOTHING
       RETURNING id, innings, over, bucket, status, created_at`,
      [userId, matchId, row.cycle, input.innings, input.over, input.bucket],
    );
    const prediction = inserted.rows[0];
    if (!prediction) {
      throw new ApiError(409, 'ALREADY_PREDICTED', 'You already made a prediction for this over.');
    }

    return {
      id: Number(prediction.id),
      innings: Number(prediction.innings),
      over: Number(prediction.over),
      bucket: prediction.bucket,
      status: prediction.status,
      createdAt:
        prediction.created_at instanceof Date
          ? prediction.created_at.toISOString()
          : new Date(prediction.created_at).toISOString(),
    };
  });
}

const LEADERBOARD_SQL = `
  SELECT DENSE_RANK() OVER (
           ORDER BY lt.points DESC, lt.exact_hits DESC, lt.scored_count DESC
         )::int AS rank,
         lt.user_id, u.name, lt.points, lt.exact_hits, lt.near_hits, lt.scored_count
  FROM leaderboard_totals lt
  JOIN users u ON u.id = lt.user_id
  WHERE lt.match_id = $1
  ORDER BY lt.points DESC, lt.exact_hits DESC, lt.scored_count DESC, u.name ASC, u.id ASC
`;

function mapEntry(row: LeaderboardRow): LeaderboardEntry {
  return {
    rank: Number(row.rank),
    userId: row.user_id,
    name: row.name,
    points: Number(row.points),
    exact: Number(row.exact_hits),
    near: Number(row.near_hits),
    scored: Number(row.scored_count),
  };
}

export async function getLeaderboardTop(matchId: string, limit = 10): Promise<LeaderboardEntry[]> {
  const result = await query<LeaderboardRow>(LEADERBOARD_SQL, [matchId]);
  return result.rows.slice(0, limit).map(mapEntry);
}

export async function getLeaderboard(
  matchId: string,
  user?: { id: string; name: string } | null,
): Promise<{ leaderboard: LeaderboardEntry[]; me?: MyLeaderboardEntry }> {
  const exists = await query(`SELECT 1 FROM matches WHERE id = $1`, [matchId]);
  if ((exists.rowCount ?? 0) === 0) {
    throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
  }
  const result = await query<LeaderboardRow>(LEADERBOARD_SQL, [matchId]);
  const leaderboard = result.rows.map(mapEntry);
  if (!user) return { leaderboard };

  const mine = leaderboard.find((entry) => entry.userId === user.id);
  const me: MyLeaderboardEntry = mine
    ? { ...mine }
    : { rank: null, userId: user.id, name: user.name, points: 0, exact: 0, near: 0, scored: 0 };
  return { leaderboard, me };
}

export function isBucket(value: unknown): value is Bucket {
  return typeof value === 'string' && (BUCKETS as readonly string[]).includes(value);
}
