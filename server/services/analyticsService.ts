// Server-side user activity tracking, country detection, match love counts, and admin monitoring.

import { query } from '../db';
import { getCountryMeta, normalizeCountryCode, parseLocaleCountry } from '@/lib/country';

export type AnalyticsEventType =
  | 'page_view'
  | 'match_click'
  | 'match_love'
  | 'login'
  | 'signup'
  | 'ai_commentary_enable'
  | 'ask_ai'
  | 'news_click';

const GEO_HEADERS = [
  'cf-ipcountry',
  'x-vercel-ip-country',
  'fly-client-country',
  'cloudfront-viewer-country',
  'x-country-code',
  'x-appengine-country',
];

function readCookieFromHeader(req: Request, name: string): string | null {
  const header = req.headers.get('cookie') ?? '';
  const prefix = `${name}=`;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

/** Resolves visitor country from explicit cookie -> CDN geo headers -> Accept-Language -> ZZ. */
export function detectRequestCountry(req: Request, bodyCountry?: string | null): string {
  const fromBody = normalizeCountryCode(bodyCountry);
  if (fromBody !== 'ZZ') return fromBody;

  const fromCookie = normalizeCountryCode(readCookieFromHeader(req, 'kb_country'));
  if (fromCookie !== 'ZZ') return fromCookie;

  for (const h of GEO_HEADERS) {
    const val = normalizeCountryCode(req.headers.get(h));
    if (val !== 'ZZ') return val;
  }

  return parseLocaleCountry(req.headers.get('accept-language'));
}

export function getRequestVisitorId(req: Request, bodyVisitorId?: string | null): string | null {
  const clean = (bodyVisitorId ?? readCookieFromHeader(req, 'kb_vid') ?? '').trim();
  if (!clean || clean.length > 80) return null;
  return clean;
}

/** Fire-and-forget event writer — never throws or blocks primary API responses. */
export async function recordUserEvent(input: {
  visitorId?: string | null;
  userId?: string | null;
  eventType: AnalyticsEventType;
  matchId?: string | null;
  matchLabel?: string | null;
  country?: string | null;
  path?: string | null;
  userAgent?: string | null;
}): Promise<void> {
  try {
    await query(
      `INSERT INTO user_events (visitor_id, user_id, event_type, match_id, match_label, country, path, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.visitorId ? input.visitorId.slice(0, 80) : null,
        input.userId ?? null,
        input.eventType,
        input.matchId ? input.matchId.slice(0, 80) : null,
        input.matchLabel ? input.matchLabel.slice(0, 140) : null,
        normalizeCountryCode(input.country),
        input.path ? input.path.slice(0, 200) : null,
        input.userAgent ? input.userAgent.slice(0, 240) : null,
      ],
    );
  } catch (err) {
    console.warn('[analytics] failed to record event:', err instanceof Error ? err.message : String(err));
  }
}

export async function toggleMatchLove(input: {
  visitorId: string;
  userId?: string | null;
  matchId: string;
  matchLabel?: string | null;
  country?: string | null;
}): Promise<{ loved: boolean; count: number }> {
  const existing = await query<{ match_id: string }>(
    `SELECT match_id FROM match_loves WHERE visitor_id = $1 AND match_id = $2`,
    [input.visitorId, input.matchId],
  );
  let loved: boolean;
  if ((existing.rowCount ?? 0) > 0) {
    await query(`DELETE FROM match_loves WHERE visitor_id = $1 AND match_id = $2`, [
      input.visitorId,
      input.matchId,
    ]);
    loved = false;
  } else {
    await query(
      `INSERT INTO match_loves (visitor_id, match_id, match_label, country)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (visitor_id, match_id) DO NOTHING`,
      [
        input.visitorId,
        input.matchId,
        input.matchLabel ? input.matchLabel.slice(0, 140) : null,
        normalizeCountryCode(input.country),
      ],
    );
    loved = true;
    void recordUserEvent({
      visitorId: input.visitorId,
      userId: input.userId ?? null,
      eventType: 'match_love',
      matchId: input.matchId,
      matchLabel: input.matchLabel ?? null,
      country: input.country ?? 'ZZ',
      path: `/match/${input.matchId}`,
    });
  }
  const countRes = await query<{ c: string }>(
    `SELECT count(*)::text AS c FROM match_loves WHERE match_id = $1`,
    [input.matchId],
  );
  return { loved, count: Number(countRes.rows[0]?.c ?? 0) };
}

export async function getMatchLoveSummary(
  visitorId?: string | null,
): Promise<{ counts: Record<string, number>; lovedByMe: string[] }> {
  const countRows = await query<{ match_id: string; c: string }>(
    `SELECT match_id, count(*)::text AS c
     FROM match_loves
     GROUP BY match_id
     ORDER BY count(*) DESC
     LIMIT 100`,
  );
  const counts: Record<string, number> = {};
  for (const row of countRows.rows) counts[row.match_id] = Number(row.c);

  let lovedByMe: string[] = [];
  if (visitorId) {
    const mine = await query<{ match_id: string }>(
      `SELECT match_id FROM match_loves WHERE visitor_id = $1`,
      [visitorId],
    );
    lovedByMe = mine.rows.map((r) => r.match_id);
  }
  return { counts, lovedByMe };
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const visible = local.length <= 2 ? local[0] ?? '*' : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export interface AdminAnalyticsSnapshot {
  users: {
    total: number;
    fans: number;
    admins: number;
    signups24h: number;
    logins24h: number;
    logins7d: number;
    recentUsers: Array<{
      id: string;
      name: string;
      emailMasked: string;
      role: string;
      createdAt: string;
      loginCount: number;
      lastLoginAt: string | null;
    }>;
  };
  activity: {
    activeVisitors24h: number;
    events24h: number;
    totalClicks: number;
    totalLoves: number;
    aiCommentaryActivations: number;
  };
  topClickedMatches: Array<{ matchId: string; label: string; clicks: number; loves: number }>;
  topLovedMatches: Array<{ matchId: string; label: string; loves: number }>;
  countries: Array<{ code: string; name: string; flag: string; events: number; uniqueVisitors: number; pct: number }>;
  recentEvents: Array<{
    id: number;
    eventType: string;
    actor: string;
    country: string;
    countryFlag: string;
    matchId: string | null;
    matchLabel: string | null;
    path: string | null;
    createdAt: string;
  }>;
}

export async function getAdminAnalytics(): Promise<AdminAnalyticsSnapshot> {
  const [
    userCountsRes,
    activityCountsRes,
    topClicksRes,
    topLovesRes,
    countriesRes,
    recentUsersRes,
    recentEventsRes,
  ] = await Promise.all([
    query<{ total: string; fans: string; admins: string; signups_24h: string }>(
      `SELECT count(*)::text AS total,
              count(*) FILTER (WHERE role = 'fan')::text AS fans,
              count(*) FILTER (WHERE role = 'admin')::text AS admins,
              count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::text AS signups_24h
       FROM users`,
    ),
    query<{
      logins_24h: string;
      logins_7d: string;
      active_visitors_24h: string;
      events_24h: string;
      total_clicks: string;
      ai_commentary: string;
      total_loves: string;
    }>(
      `SELECT
         count(*) FILTER (WHERE event_type = 'login' AND created_at >= now() - interval '24 hours')::text AS logins_24h,
         count(*) FILTER (WHERE event_type = 'login' AND created_at >= now() - interval '7 days')::text AS logins_7d,
         count(DISTINCT COALESCE(visitor_id, user_id::text)) FILTER (WHERE created_at >= now() - interval '24 hours')::text AS active_visitors_24h,
         count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::text AS events_24h,
         count(*) FILTER (WHERE event_type = 'match_click')::text AS total_clicks,
         count(*) FILTER (WHERE event_type = 'ai_commentary_enable')::text AS ai_commentary,
         (SELECT count(*)::text FROM match_loves) AS total_loves
       FROM user_events`,
    ),
    query<{ match_id: string; label: string | null; clicks: string; loves: string }>(
      `SELECT e.match_id,
              max(e.match_label) AS label,
              count(*)::text AS clicks,
              COALESCE((SELECT count(*)::text FROM match_loves ml WHERE ml.match_id = e.match_id), '0') AS loves
       FROM user_events e
       WHERE e.event_type = 'match_click' AND e.match_id IS NOT NULL
       GROUP BY e.match_id
       ORDER BY count(*) DESC
       LIMIT 10`,
    ),
    query<{ match_id: string; label: string | null; loves: string }>(
      `SELECT match_id, max(match_label) AS label, count(*)::text AS loves
       FROM match_loves
       GROUP BY match_id
       ORDER BY count(*) DESC
       LIMIT 10`,
    ),
    query<{ country: string; events: string; visitors: string }>(
      `SELECT country,
              count(*)::text AS events,
              count(DISTINCT COALESCE(visitor_id, user_id::text))::text AS visitors
       FROM user_events
       GROUP BY country
       ORDER BY count(*) DESC
       LIMIT 12`,
    ),
    query<{
      id: string;
      name: string;
      email: string;
      role: string;
      created_at: Date | string;
      login_count: string;
      last_login_at: Date | string | null;
    }>(
      `SELECT u.id, u.name, u.email, u.role, u.created_at,
              count(e.id) FILTER (WHERE e.event_type = 'login')::text AS login_count,
              max(e.created_at) FILTER (WHERE e.event_type = 'login') AS last_login_at
       FROM users u
       LEFT JOIN user_events e ON e.user_id = u.id
       GROUP BY u.id
       ORDER BY COALESCE(max(e.created_at), u.created_at) DESC
       LIMIT 20`,
    ),
    query<{
      id: string;
      event_type: string;
      user_name: string | null;
      visitor_id: string | null;
      country: string;
      match_id: string | null;
      match_label: string | null;
      path: string | null;
      created_at: Date | string;
    }>(
      `SELECT e.id::text, e.event_type, u.name AS user_name, e.visitor_id, e.country, e.match_id, e.match_label, e.path, e.created_at
       FROM user_events e
       LEFT JOIN users u ON u.id = e.user_id
       ORDER BY e.id DESC
       LIMIT 35`,
    ),
  ]);

  const uRow = userCountsRes.rows[0];
  const aRow = activityCountsRes.rows[0];
  const totalCountryEvents = Math.max(
    1,
    countriesRes.rows.reduce((sum, r) => sum + Number(r.events), 0),
  );

  return {
    users: {
      total: Number(uRow?.total ?? 0),
      fans: Number(uRow?.fans ?? 0),
      admins: Number(uRow?.admins ?? 0),
      signups24h: Number(uRow?.signups_24h ?? 0),
      logins24h: Number(aRow?.logins_24h ?? 0),
      logins7d: Number(aRow?.logins_7d ?? 0),
      recentUsers: recentUsersRes.rows.map((r) => ({
        id: r.id,
        name: r.name,
        emailMasked: maskEmail(r.email),
        role: r.role,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : new Date(r.created_at).toISOString(),
        loginCount: Number(r.login_count ?? 0),
        lastLoginAt: r.last_login_at
          ? r.last_login_at instanceof Date
            ? r.last_login_at.toISOString()
            : new Date(r.last_login_at).toISOString()
          : null,
      })),
    },
    activity: {
      activeVisitors24h: Number(aRow?.active_visitors_24h ?? 0),
      events24h: Number(aRow?.events_24h ?? 0),
      totalClicks: Number(aRow?.total_clicks ?? 0),
      totalLoves: Number(aRow?.total_loves ?? 0),
      aiCommentaryActivations: Number(aRow?.ai_commentary ?? 0),
    },
    topClickedMatches: topClicksRes.rows.map((r) => ({
      matchId: r.match_id,
      label: r.label || r.match_id,
      clicks: Number(r.clicks),
      loves: Number(r.loves),
    })),
    topLovedMatches: topLovesRes.rows.map((r) => ({
      matchId: r.match_id,
      label: r.label || r.match_id,
      loves: Number(r.loves),
    })),
    countries: countriesRes.rows.map((r) => {
      const meta = getCountryMeta(r.country);
      const events = Number(r.events);
      return {
        code: meta.code,
        name: meta.name,
        flag: meta.flag,
        events,
        uniqueVisitors: Number(r.visitors),
        pct: Math.round((events / totalCountryEvents) * 100),
      };
    }),
    recentEvents: recentEventsRes.rows.map((r) => {
      const meta = getCountryMeta(r.country);
      return {
        id: Number(r.id),
        eventType: r.event_type,
        actor: r.user_name || (r.visitor_id ? `Visitor ${r.visitor_id.slice(0, 6)}` : 'Guest'),
        country: meta.name,
        countryFlag: meta.flag,
        matchId: r.match_id,
        matchLabel: r.match_label,
        path: r.path,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : new Date(r.created_at).toISOString(),
      };
    }),
  };
}
