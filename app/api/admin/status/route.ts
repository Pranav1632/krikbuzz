// Operator/demo control panel status (separate from the Round 2 fan/admin JWT API contract).
import { readAdminPanelSession } from '@/server/adminPanelAuth';
import { getPoolStats } from '@/server/db';
import { handle, json } from '@/server/http';
import { getRedis, redisEnabled } from '@/server/redis';
import { getRuntimeControlsSnapshot } from '@/server/runtimeControls';
import { resolveKeepAliveConfig } from '@/server/services/keepAlive';
import { getLiveMetrics } from '@/server/services/liveService';
import { getNewsMetrics } from '@/server/services/newsService';
import { getHub } from '@/server/ws/hub';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  return handle(async () => {
    const session = readAdminPanelSession(req);
    if (!session) {
      return json({ authenticated: false }, { status: 401 });
    }
    const memory = process.memoryUsage();
    const [live, news] = await Promise.all([getLiveMetrics(), getNewsMetrics()]);
    const redis = redisEnabled() ? getRedis() : null;
    return json({
      authenticated: true,
      username: session.username,
      controls: getRuntimeControlsSnapshot(),
      keepAlive: resolveKeepAliveConfig(),
      system: {
        uptimeSec: Math.round(process.uptime()),
        memoryMb: {
          rss: Math.round(memory.rss / 1024 / 1024),
          heapUsed: Math.round(memory.heapUsed / 1024 / 1024),
        },
        db: getPoolStats(),
        redis: { enabled: redisEnabled(), status: redis ? redis.status : 'disabled' },
        ws: getHub().stats(),
        live,
        news,
      },
    });
  });
}
