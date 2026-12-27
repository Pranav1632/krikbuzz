import { findOrCreateGoogleUser, signToken, verifyGoogleIdToken } from '@/server/auth';
import { getClientIp, handle, json, readJsonBody } from '@/server/http';
import {
  detectRequestCountry,
  getRequestVisitorId,
  recordUserEvent,
} from '@/server/services/analyticsService';
import { checkLoginRateLimit, rateLimitError } from '@/server/services/rateLimit';
import { googleAuthSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/auth/google { idToken } -> 200 { token, user, isNewUser }
 * Verifies Google Identity Services RS256 ID token, finds/creates a fan account,
 * and issues the exact same Bearer JWT used by all Round 2 endpoints.
 */
export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const input = googleAuthSchema.parse(await readJsonBody(req));
    const limit = await checkLoginRateLimit(getClientIp(req), 'google-oauth');
    if (!limit.allowed) {
      throw rateLimitError(
        limit.retryAfterSeconds,
        `Too many sign-in attempts. Try again in ${limit.retryAfterSeconds}s.`,
      );
    }
    const profile = await verifyGoogleIdToken(input.idToken);
    const { user, isNewUser } = await findOrCreateGoogleUser(profile);
    const token = await signToken(user);
    void recordUserEvent({
      visitorId: getRequestVisitorId(req),
      userId: user.id,
      eventType: isNewUser ? 'signup' : 'login',
      country: detectRequestCountry(req),
      path: '/api/auth/google',
      userAgent: req.headers.get('user-agent'),
    });
    return json({ token, user, isNewUser });
  });
}
