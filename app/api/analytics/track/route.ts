import { z } from 'zod';
import { getOptionalUser } from '@/server/auth';
import { getClientIp, handle, json, readJsonBody } from '@/server/http';
import {
  detectRequestCountry,
  getRequestVisitorId,
  recordUserEvent,
} from '@/server/services/analyticsService';
import { checkRateLimit } from '@/server/services/rateLimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const trackSchema = z.object({
  visitorId: z.string().max(80).nullable().optional(),
  eventType: z.enum([
    'page_view',
    'match_click',
    'match_love',
    'news_click',
    'ask_ai',
    'ai_commentary_enable',
  ]),
  matchId: z.string().max(80).nullable().optional(),
  matchLabel: z.string().max(140).nullable().optional(),
  country: z.string().max(8).nullable().optional(),
  path: z.string().max(200).nullable().optional(),
});

/**
 * POST /api/analytics/track
 * Records consented first-party activity events (clicks, page views, country share).
 * Never fails the client UI; rate-limited per IP.
 */
export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const rl = await checkRateLimit({
      key: `analytics:${getClientIp(req)}`,
      limit: 60,
      windowMs: 60_000,
    });
    if (!rl.allowed) return json({ ok: false, limited: true }, { status: 429 });

    const body = trackSchema.parse(await readJsonBody(req));
    const user = await getOptionalUser(req);
    await recordUserEvent({
      visitorId: getRequestVisitorId(req, body.visitorId ?? null),
      userId: user?.id ?? null,
      eventType: body.eventType,
      matchId: body.matchId ?? null,
      matchLabel: body.matchLabel ?? null,
      country: detectRequestCountry(req, body.country ?? null),
      path: body.path ?? null,
      userAgent: req.headers.get('user-agent'),
    });
    return json({ ok: true });
  });
}
