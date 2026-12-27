import { getClientIp, handle, json, readJsonBody } from '@/server/http';
import { askMatchDetailed } from '@/server/services/askService';
import { checkAskRateLimit, rateLimitError } from '@/server/services/rateLimit';
import { askSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/matches/:id/ask {question} (public) -> 200 {answer}
 * Grounded in stored match facts only; unsupported questions get a canonical refusal.
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const input = askSchema.parse(await readJsonBody(req));
    const limit = await checkAskRateLimit(getClientIp(req));
    if (!limit.allowed) {
      throw rateLimitError(
        limit.retryAfterSeconds,
        `Too many questions right now. Try again in ${limit.retryAfterSeconds}s.`,
      );
    }
    const result = await askMatchDetailed(matchId, input.question);
    return json(result);
  });
}
