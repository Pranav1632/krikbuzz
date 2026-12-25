import { ApiError, handle, json } from '@/server/http';
import { getBallsSince, matchExists } from '@/server/services/matchService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/matches/:id/balls?since=<seq> -> {balls:[...]}
 * Returns balls with seq STRICTLY greater than `since`, in ascending seq order.
 * `since` defaults to 0 (all retained balls); malformed values are rejected with 400.
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const url = new URL(req.url);

    const sinceRaw = url.searchParams.get('since');
    let since = 0;
    if (sinceRaw !== null && sinceRaw.trim() !== '') {
      if (!/^\d+$/.test(sinceRaw.trim())) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'since must be a non-negative integer.');
      }
      since = Number(sinceRaw.trim());
      if (!Number.isSafeInteger(since)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'since is too large.');
      }
    }

    const limitRaw = url.searchParams.get('limit');
    let limit = 500;
    if (limitRaw !== null && limitRaw.trim() !== '') {
      if (!/^\d+$/.test(limitRaw.trim())) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'limit must be a positive integer.');
      }
      limit = Math.min(1000, Math.max(1, Number(limitRaw)));
    }

    if (!(await matchExists(matchId))) {
      throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
    }

    const balls = await getBallsSince(matchId, since, limit);
    return json({ balls });
  });
}
