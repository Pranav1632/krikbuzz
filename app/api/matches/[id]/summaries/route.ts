import { ApiError, handle, json } from '@/server/http';
import { matchExists } from '@/server/services/matchService';
import { listSummaries } from '@/server/services/summaryService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/** GET /api/matches/:id/summaries -> {summaries: [...]} (newest first; summary + 3 highlights). */
export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    if (!(await matchExists(matchId))) {
      throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
    }
    const summaries = await listSummaries(matchId, 12);
    return json({ summaries });
  });
}
