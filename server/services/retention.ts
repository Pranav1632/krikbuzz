// Storage retention: keeps the free-tier Postgres small (< ~20 MB) without losing
// leaderboard totals or the replay window. Runs off the hot path after cycle completions.
import { query } from '../db';

export const BALL_CYCLES_KEPT = 2; // current + previous cycle
export const CHAT_MESSAGES_KEPT = 200;
export const SUMMARY_CYCLES_KEPT = 3;

// Global tables (not tied to one simulated match).
export const NEWS_ARTICLES_KEPT = 300; // keep at least the latest N stories
export const NEWS_ARTICLES_MAX_AGE_DAYS = 30; // ...or anything published/fetched within N days
export const LIVE_COMPLETED_MAX_AGE_DAYS = 7; // completed upstream snapshots older than this go
export const MODERATION_EVENTS_MAX_AGE_DAYS = 30; // moderation audit rows older than this go
export const ANALYTICS_EVENTS_MAX_AGE_DAYS = 30; // user activity telemetry rows older than this go

/**
 * Prunes global tables that grow with upstream feeds and traffic:
 *  - news_articles: keeps the newest NEWS_ARTICLES_KEPT rows plus every row from the last
 *    NEWS_ARTICLES_MAX_AGE_DAYS days; older rows outside that window are deleted.
 *  - live_matches: completed Cricbuzz snapshots not refreshed for LIVE_COMPLETED_MAX_AGE_DAYS.
 *  - moderation_events: audit rows older than MODERATION_EVENTS_MAX_AGE_DAYS.
 */
export async function runGlobalRetention(): Promise<void> {
  await query(
    `DELETE FROM news_articles
     WHERE id NOT IN (
       SELECT id FROM news_articles
       ORDER BY COALESCE(published_at, fetched_at) DESC, fetched_at DESC, id DESC
       LIMIT $1
     )
     AND COALESCE(published_at, fetched_at) < now() - ($2::int * interval '1 day')`,
    [NEWS_ARTICLES_KEPT, NEWS_ARTICLES_MAX_AGE_DAYS],
  );
  await query(
    `DELETE FROM live_matches
     WHERE COALESCE(payload->>'stateGroup', '') = 'completed'
       AND updated_at < now() - ($1::int * interval '1 day')`,
    [LIVE_COMPLETED_MAX_AGE_DAYS],
  );
  await query(
    `DELETE FROM moderation_events
     WHERE created_at < now() - ($1::int * interval '1 day')`,
    [MODERATION_EVENTS_MAX_AGE_DAYS],
  );
  await query(
    `DELETE FROM user_events
     WHERE created_at < now() - ($1::int * interval '1 day')`,
    [ANALYTICS_EVENTS_MAX_AGE_DAYS],
  );
}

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
  await runGlobalRetention();
}
