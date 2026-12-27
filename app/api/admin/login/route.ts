// Operator/demo control panel login (separate from the Round 2 fan/admin JWT API contract).
import { z } from 'zod';
import {
  buildAdminPanelSetCookie,
  createAdminPanelCookieValue,
  verifyAdminPanelCredentials,
} from '@/server/adminPanelAuth';
import { ApiError, getClientIp, handle, json, readJsonBody } from '@/server/http';
import { checkRateLimit, rateLimitError } from '@/server/services/rateLimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const bodySchema = z.object({
  username: z.string().trim().min(1).max(80),
  password: z.string().min(1).max(200),
});

export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const input = bodySchema.parse(await readJsonBody(req));
    const ip = getClientIp(req);
    const limit = await checkRateLimit({
      key: `krikbuzz:rl:adminpanel:${ip}`,
      limit: 10,
      windowMs: 60_000,
    });
    if (!limit.allowed) {
      throw rateLimitError(
        limit.retryAfterSeconds,
        `Too many login attempts. Try again in ${limit.retryAfterSeconds}s.`,
      );
    }
    if (!verifyAdminPanelCredentials(input.username, input.password)) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.');
    }
    const cookieVal = createAdminPanelCookieValue(input.username);
    return json(
      { ok: true, username: input.username },
      { headers: { 'Set-Cookie': buildAdminPanelSetCookie(cookieVal) } },
    );
  });
}
