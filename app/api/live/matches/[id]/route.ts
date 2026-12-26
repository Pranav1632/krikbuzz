import { handle, json } from '@/server/http';
import { getLiveMatchDetail } from '@/server/services/liveService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/live/matches/:id -> { match, meta }
 * Accepts `cb-<cricbuzzId>` or the bare numeric Cricbuzz match id.
 * Includes header, miniscore (striker/non-striker/bowler), recent commentary and full scorecard.
 */
export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const started = Date.now();
    const payload = await getLiveMatchDetail(decodeURIComponent(id));
    const dur = Date.now() - started;
    return json(payload, {
      headers: {
        'Cache-Control': 'public, max-age=1, stale-while-revalidate=5',
        'X-Krikbuzz-Cache': payload.meta.cache,
        'Server-Timing': `live-detail;dur=${dur}`,
      },
    });
  });
}
