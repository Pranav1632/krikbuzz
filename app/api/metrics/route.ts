import { getPoolStats } from '@/server/db';
import { handle, json } from '@/server/http';
import { getRedis, redisEnabled } from '@/server/redis';
import { getLiveMetrics } from '@/server/services/liveService';
import { getNewsMetrics } from '@/server/services/newsService';
import { getHub } from '@/server/ws/hub';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/metrics -> live-feed, news-desk, DB pool, Redis and WebSocket hub health.
 * Lightweight operator view (no auth, no secrets) for uptime checks and the walkthrough.
 */
export async function GET(): Promise<Response> {
  return handle(async () => {
    const memory = process.memoryUsage();
    const [live, news] = await Promise.all([getLiveMetrics(), getNewsMetrics()]);
    const redis = redisEnabled() ? getRedis() : null;
    return json({
      status: 'ok',
      time: new Date().toISOString(),
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      memoryMb: {
        rss: Math.round(memory.rss / 1024 / 1024),
        heapUsed: Math.round(memory.heapUsed / 1024 / 1024),
      },
      db: getPoolStats(),
      redis: {
        enabled: redisEnabled(),
        status: redis ? redis.status : 'disabled',
      },
      ws: getHub().stats(),
      live,
      news,
    });
  });
}
