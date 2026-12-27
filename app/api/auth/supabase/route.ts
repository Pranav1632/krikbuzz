import { findOrCreateGoogleUser, signToken, verifySupabaseAccessToken } from '@/server/auth';
import { getClientIp, handle, json, readJsonBody } from '@/server/http';
import {
  detectRequestCountry,
  getRequestVisitorId,
  recordUserEvent,
} from '@/server/services/analyticsService';
import { checkLoginRateLimit, rateLimitError } from '@/server/services/rateLimit';
import { supabaseAuthSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/auth/supabase { accessToken } -> 200 { token, user, isNewUser }
 * Verifies a Supabase Auth access token (e.g. from Google OAuth via Supabase),
 * syncs the user into Postgres `users`, and issues the standard Krikbuzz Bearer JWT.
 */
export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const input = supabaseAuthSchema.parse(await readJsonBody(req));
    const limit = await checkLoginRateLimit(getClientIp(req), 'supabase-oauth');
    if (!limit.allowed) {
      throw rateLimitError(
        limit.retryAfterSeconds,
        `Too many sign-in attempts. Try again in ${limit.retryAfterSeconds}s.`,
      );
    }
    const profile = await verifySupabaseAccessToken(input.accessToken);
    const { user, isNewUser } = await findOrCreateGoogleUser(profile);
    const token = await signToken(user);
    void recordUserEvent({
      visitorId: getRequestVisitorId(req),
      userId: user.id,
      eventType: isNewUser ? 'signup' : 'login',
      country: detectRequestCountry(req),
      path: '/api/auth/supabase',
      userAgent: req.headers.get('user-agent'),
    });
    return json({ token, user, isNewUser });
  });
}
