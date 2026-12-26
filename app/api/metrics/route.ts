import { handle, json } from '@/server/http';
import { getLiveMetrics } from '@/server/services/liveService';
import { getNewsMetrics } from '@/server/services/newsService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/metrics -> live-feed and news-desk health: cache hit/coalesce counters, circuit
 * breaker state, last poll/ingest timestamps, AI analysis counts and process memory.
 * Lightweight operator view (no auth, no secrets) for uptime checks and the walkthrough.
 */
export async function GET(): Promise<Response> {
  return handle(async () => {
    const memory = process.memoryUsage();
    const [live, news] = await Promise.all([getLiveMetrics(), getNewsMetrics()]);
    return json({
      status: 'ok',
      time: new Date().toISOString(),
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      memoryMb: {
        rss: Math.round(memory.rss / 1024 / 1024),
        heapUsed: Math.round(memory.heapUsed / 1024 / 1024),
      },
      live,
      news,
    });
  });
}
