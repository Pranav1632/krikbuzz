// Web Push for wicket notifications (bonus).
//
// - VAPID keys live only in env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
// - `POST /api/push/subscribe` stores the browser's PushSubscription (owned by the logged-in user)
// - on every wicket ball commit, `sendWicketPush` runs off the hot path; expired endpoints (404/410)
//   are pruned; any failure is swallowed + logged so the live ball feed is never affected.
// web-push v4 is a native ESM package with named exports (no default export).
import { sendNotification, setVapidDetails } from 'web-push';
import { query } from '../db';
import { ApiError } from '../http';
import type { WireBall } from './ballMapper';

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface WicketPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  seq: number;
  matchId: string;
}

interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

function readVapid(): VapidConfig | null {
  const publicKey = (process.env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY ?? '').trim();
  const subject = (process.env.VAPID_SUBJECT ?? '').trim() || 'mailto:admin@krikbuzz.test';
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject };
}

/** Public key handed to the browser (safe to expose); null when push is not configured. */
export function getVapidPublicKey(): string | null {
  return readVapid()?.publicKey ?? null;
}

export function isPushEnabled(): boolean {
  return readVapid() !== null;
}

let configuredFor: string | null = null;
let warnedInvalid = false;

function configureVapid(): boolean {
  const env = readVapid();
  if (!env) return false;
  if (configuredFor !== env.publicKey) {
    try {
      setVapidDetails(env.subject, env.publicKey, env.privateKey);
      configuredFor = env.publicKey;
      warnedInvalid = false;
    } catch (err) {
      if (!warnedInvalid) {
        warnedInvalid = true;
        console.error('[push] invalid VAPID configuration:', err instanceof Error ? err.message : String(err));
      }
      return false;
    }
  }
  return true;
}

/** Store (or refresh) a browser push subscription for a user. */
export async function subscribePush(
  userId: string,
  subscription: PushSubscriptionInput,
): Promise<{ id: number; endpoint: string }> {
  if (!isPushEnabled()) {
    throw new ApiError(503, 'PUSH_NOT_CONFIGURED', 'Wicket notifications are not configured on this server.');
  }
  const result = await query<{ id: number | string }>(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (endpoint) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       p256dh = EXCLUDED.p256dh,
       auth = EXCLUDED.auth
     RETURNING id`,
    [userId, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth],
  );
  return { id: Number(result.rows[0].id), endpoint: subscription.endpoint };
}

/** Remove a subscription owned by this user. Returns true when a row was deleted. */
export async function unsubscribePush(userId: string, endpoint: string): Promise<boolean> {
  const result = await query(
    `DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2`,
    [endpoint, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

const WICKET_WORDS: Record<string, string> = {
  bowled: 'bowled',
  caught: 'caught',
  lbw: 'lbw',
  stumped: 'stumped',
};

/** Builds the notification for a wicket ball from stored ball data only. */
export function buildWicketPush(matchId: string, ball: WireBall): WicketPushPayload {
  const how = ball.wicketType ? (WICKET_WORDS[ball.wicketType] ?? ball.wicketType) : 'out';
  const who = ball.dismissed ?? ball.batter;
  return {
    title: 'Wicket! 🏏',
    body: `${who} ${how} — ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs} ov)`,
    // Deep-link straight to the match centre, not the portal home.
    url: `/match/${encodeURIComponent(matchId)}`,
    tag: `wicket-${matchId}-${ball.seq}`,
    seq: ball.seq,
    matchId,
  };
}

const SEND_BATCH_SIZE = 25;
const SEND_TIMEOUT_MS = 3000;
const MAX_SUBSCRIPTIONS_PER_BALL = 5000;

/**
 * Fan a wicket notification out to every stored subscription. Never throws.
 * Returns how many notifications were accepted and how many stale endpoints were pruned.
 */
export async function sendWicketPush(input: {
  matchId: string;
  ball: WireBall;
}): Promise<{ sent: number; removed: number; total: number }> {
  if (!isPushEnabled() || !configureVapid()) return { sent: 0, removed: 0, total: 0 };

  let rows: Array<{ id: number | string; endpoint: string; p256dh: string; auth: string }>;
  try {
    const result = await query<{ id: number | string; endpoint: string; p256dh: string; auth: string }>(
      `SELECT id, endpoint, p256dh, auth FROM push_subscriptions ORDER BY id DESC LIMIT $1`,
      [MAX_SUBSCRIPTIONS_PER_BALL],
    );
    rows = result.rows;
  } catch (err) {
    console.error('[push] could not load subscriptions:', err instanceof Error ? err.message : String(err));
    return { sent: 0, removed: 0, total: 0 };
  }
  if (rows.length === 0) return { sent: 0, removed: 0, total: 0 };

  const payload = JSON.stringify(buildWicketPush(input.matchId, input.ball));
  let sent = 0;
  let removed = 0;
  const staleIds: Array<number | string> = [];

  for (let start = 0; start < rows.length; start += SEND_BATCH_SIZE) {
    const batch = rows.slice(start, start + SEND_BATCH_SIZE);
    const outcomes = await Promise.allSettled(
      batch.map((row) =>
        sendNotification(
          { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
          payload,
          { timeout: SEND_TIMEOUT_MS, TTL: 600, urgency: 'high' },
        ),
      ),
    );
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') {
        sent += 1;
        return;
      }
      const status = (outcome.reason as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        staleIds.push(batch[index].id);
      }
    });
  }

  if (staleIds.length > 0) {
    try {
      const deleted = await query(`DELETE FROM push_subscriptions WHERE id = ANY($1::bigint[])`, [
        staleIds.map((id) => Number(id)),
      ]);
      removed = deleted.rowCount ?? 0;
    } catch (err) {
      console.error('[push] failed to prune stale subscriptions:', err instanceof Error ? err.message : String(err));
    }
  }
  if (sent > 0 || removed > 0) {
    console.log(
      `[push] wicket ${input.matchId}#${input.ball.seq}: sent=${sent} pruned=${removed} total=${rows.length}`,
    );
  }
  return { sent, removed, total: rows.length };
}
