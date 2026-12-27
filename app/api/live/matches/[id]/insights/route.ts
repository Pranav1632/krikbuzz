import { handle, json } from '@/server/http';
import { getLiveMatchInsights } from '@/server/services/liveAiService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/live/matches/:id/insights[?refresh=1]
 * Grounded AI match summary + 3 highlights + win probability + score projection curve + next-over prediction.
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const url = new URL(req.url);
    const forceRefresh = url.searchParams.get('refresh') === '1';
    const payload = await getLiveMatchInsights(decodeURIComponent(id), { forceRefresh });
    return json(payload, {
      headers: {
        'Cache-Control': forceRefresh ? 'no-store' : 'public, max-age=15, stale-while-revalidate=30',
        'X-Krikbuzz-AI-Source': payload.source,
      },
    });
  });
}
