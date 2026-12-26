import { handle, json } from '@/server/http';
import { listLiveMatches } from '@/server/services/liveService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/live/matches -> { matches: [...], meta }
 * Real cricket scores from Cricbuzz (live, innings break, upcoming, completed), served from the
 * in-memory single-flight cache (fresh ~1.8 s) that the background poller keeps warm. Upstream
 * failures fall back to the last good payload / durable Postgres snapshot instead of erroring.
 */
export async function GET(): Promise<Response> {
  return handle(async () => {
    const started = Date.now();
    const payload = await listLiveMatches();
    const dur = Date.now() - started;
    return json(payload, {
      headers: {
        'Cache-Control': 'public, max-age=1, stale-while-revalidate=5',
        'X-Krikbuzz-Cache': payload.meta.cache,
        'Server-Timing': `live;dur=${dur}`,
      },
    });
  });
}
