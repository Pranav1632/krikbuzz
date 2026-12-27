import { handle, json } from '@/server/http';
import { getRuntimeSimTargetMs } from '@/server/runtimeControls';
import { isLiveDisabled } from '@/server/services/liveService';
import { isNewsDisabled } from '@/server/services/newsService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/health -> {status:"ok", ...}
 * Kept deliberately cheap (no DB / upstream calls) so it doubles as a load-balancer probe.
 * `simTargetMs` lets clients and verify scripts adapt to the configured demo cadence.
 */
export async function GET(): Promise<Response> {
  return handle(() =>
    json({
      status: 'ok',
      time: new Date().toISOString(),
      simTargetMs: getRuntimeSimTargetMs(),
      live: !isLiveDisabled(),
      news: !isNewsDisabled(),
    }),
  );
}
