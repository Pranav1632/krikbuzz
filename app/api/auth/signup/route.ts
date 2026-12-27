import { createUser, signToken, toPublicUser } from '@/server/auth';
import { getClientIp, handle, json, readJsonBody } from '@/server/http';
import { detectRequestCountry, getRequestVisitorId, recordUserEvent } from '@/server/services/analyticsService';
import { checkSignupRateLimit, rateLimitError } from '@/server/services/rateLimit';
import { signupSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** POST /api/auth/signup {email, password, name} -> 201 {token, user}. Always creates a fan. */
export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const input = signupSchema.parse(await readJsonBody(req));
    const limit = await checkSignupRateLimit(getClientIp(req));
    if (!limit.allowed) {
      throw rateLimitError(
        limit.retryAfterSeconds,
        `Too many signup attempts from this address. Try again in ${limit.retryAfterSeconds}s.`,
      );
    }
    const created = await createUser({
      email: input.email,
      password: input.password,
      name: input.name,
      role: 'fan',
    });
    const user = toPublicUser(created);
    const token = await signToken(user);
    void recordUserEvent({
      visitorId: getRequestVisitorId(req),
      userId: user.id,
      eventType: 'signup',
      country: detectRequestCountry(req),
      path: '/api/auth/signup',
      userAgent: req.headers.get('user-agent'),
    });
    return json({ token, user }, { status: 201 });
  });
}
