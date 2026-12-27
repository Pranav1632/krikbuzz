import { z } from 'zod';
import { getOptionalUser } from '@/server/auth';
import { ApiError, getClientIp, handle, json, readJsonBody } from '@/server/http';
import {
  detectRequestCountry,
  getMatchLoveSummary,
  getRequestVisitorId,
  toggleMatchLove,
} from '@/server/services/analyticsService';
import { checkRateLimit } from '@/server/services/rateLimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const loveSchema = z.object({
  matchId: z.string().trim().min(1).max(80),
  matchLabel: z.string().max(140).nullable().optional(),
  visitorId: z.string().max(80).nullable().optional(),
  country: z.string().max(8).nullable().optional(),
});

/** GET /api/analytics/love -> { counts, lovedByMe, detectedCountry } */
export async function GET(req: Request): Promise<Response> {
  return handle(async () => {
    const user = await getOptionalUser(req);
    const visitorId = getRequestVisitorId(req) ?? (user ? `user:${user.id}` : null);
    const summary = await getMatchLoveSummary(visitorId);
    const detectedCountry = detectRequestCountry(req);
    return json({ ...summary, detectedCountry });
  });
}

/** POST /api/analytics/love { matchId, matchLabel?, visitorId? } -> { loved, count } */
export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const rl = await checkRateLimit({
      key: `love:${getClientIp(req)}`,
      limit: 30,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      throw new ApiError(429, 'RATE_LIMITED', 'Slow down a bit before toggling again.');
    }
    const body = loveSchema.parse(await readJsonBody(req));
    const user = await getOptionalUser(req);
    const visitorId =
      getRequestVisitorId(req, body.visitorId ?? null) ??
      (user ? `user:${user.id}` : `ip:${getClientIp(req)}`);
    const result = await toggleMatchLove({
      visitorId,
      userId: user?.id ?? null,
      matchId: body.matchId,
      matchLabel: body.matchLabel ?? null,
      country: detectRequestCountry(req, body.country ?? null),
    });
    return json(result);
  });
}
