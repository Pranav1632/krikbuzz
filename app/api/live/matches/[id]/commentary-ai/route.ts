import { requireAuth } from '@/server/auth';
import { getClientIp, handle, json } from '@/server/http';
import { detectRequestCountry, getRequestVisitorId, recordUserEvent } from '@/server/services/analyticsService';
import { enhanceLiveMatchCommentary } from '@/server/services/liveAiService';
import { checkAskRateLimit, rateLimitError } from '@/server/services/rateLimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/live/matches/:id/commentary-ai
 * Optional AI commentary upgrade for real live Cricbuzz matches.
 * Sign-in compulsory: requires a valid Authorization: Bearer <token> JWT (401 otherwise).
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const user = await requireAuth(req);
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const limit = await checkAskRateLimit(`comm-ai:${user.id}:${getClientIp(req)}`);
    if (!limit.allowed) {
      throw rateLimitError(
        limit.retryAfterSeconds,
        `Too many AI commentary requests. Try again in ${limit.retryAfterSeconds}s.`,
      );
    }
    const result = await enhanceLiveMatchCommentary(matchId);
    void recordUserEvent({
      visitorId: getRequestVisitorId(req),
      userId: user.id,
      eventType: 'ai_commentary_enable',
      matchId,
      matchLabel: result.matchLabel,
      country: detectRequestCountry(req),
      path: `/match/${matchId}`,
      userAgent: req.headers.get('user-agent'),
    });
    return json(result);
  });
}
