import { findUserByEmail, hashPassword, signToken, toPublicUser, verifyPassword } from '@/server/auth';
import { ApiError, getClientIp, handle, json, readJsonBody } from '@/server/http';
import { detectRequestCountry, getRequestVisitorId, recordUserEvent } from '@/server/services/analyticsService';
import { checkLoginRateLimit, rateLimitError } from '@/server/services/rateLimit';
import { loginSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Used to equalize password-check timing for unknown emails (avoids user enumeration).
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) dummyHashPromise = hashPassword('not-a-real-password-timing-pad');
  return dummyHashPromise;
}

/** POST /api/auth/login {email, password} -> 200 {token, user} or 401 INVALID_CREDENTIALS. */
export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const input = loginSchema.parse(await readJsonBody(req));
    const limit = await checkLoginRateLimit(getClientIp(req), input.email);
    if (!limit.allowed) {
      throw rateLimitError(
        limit.retryAfterSeconds,
        `Too many login attempts. Try again in ${limit.retryAfterSeconds}s.`,
      );
    }
    const row = await findUserByEmail(input.email);
    if (!row) {
      await verifyPassword(input.password, await getDummyHash()).catch(() => false);
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }
    const valid = await verifyPassword(input.password, row.password_hash ?? '');
    if (!valid) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }
    const user = toPublicUser(row);
    const token = await signToken(user);
    void recordUserEvent({
      visitorId: getRequestVisitorId(req),
      userId: user.id,
      eventType: 'login',
      country: detectRequestCountry(req),
      path: '/api/auth/login',
      userAgent: req.headers.get('user-agent'),
    });
    return json({ token, user });
  });
}
