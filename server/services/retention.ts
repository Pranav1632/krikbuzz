// Storage retention: keeps the free-tier Postgres small (< ~20 MB) without losing
// leaderboard totals or the replay window. Runs off the hot path after cycle completions.
import { query } from '../db';

export const BALL_CYCLES_KEPT = 2; // current + previous cycle
export const CHAT_MESSAGES_KEPT = 200;
export const SUMMARY_CYCLES_KEPT = 3;

export async function runRetention(matchId: string, currentCycle: number): Promise<void> {
  await query(`DELETE FROM balls WHERE match_id = $1 AND cycle < $2`, [
    matchId,
    Math.max(1, currentCycle - (BALL_CYCLES_KEPT - 1)),
  ]);
  await query(
    `DELETE FROM chat_messages
     WHERE match_id = $1
       AND id NOT IN (
         SELECT id FROM chat_messages WHERE match_id = $1 ORDER BY id DESC LIMIT $2
       )`,
    [matchId, CHAT_MESSAGES_KEPT],
  );
  await query(`DELETE FROM innings_summaries WHERE match_id = $1 AND cycle < $2`, [
    matchId,
    Math.max(1, currentCycle - (SUMMARY_CYCLES_KEPT - 1)),
  ]);
}
