import { getClientIp, handle, json, readJsonBody } from '@/server/http';
import { askLiveMatch } from '@/server/services/liveAiService';
import { checkAskRateLimit, rateLimitError } from '@/server/services/rateLimit';
import { askSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/live/matches/:id/ask { question }
 * Parallel grounded tool-calling + mandatory AI fallback for real live Cricbuzz matches.
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const input = askSchema.parse(await readJsonBody(req));
    const limit = await checkAskRateLimit(getClientIp(req));
    if (!limit.allowed) {
      throw rateLimitError(
        limit.retryAfterSeconds,
        `Too many questions right now. Try again in ${limit.retryAfterSeconds}s.`,
      );
    }
    const payload = await askLiveMatch(decodeURIComponent(id), input.question);
    return json(payload);
  });
}
