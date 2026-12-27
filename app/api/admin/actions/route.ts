// Operator/demo manual actions (separate from the Round 2 fan/admin JWT API contract).
import { z } from 'zod';
import { requireAdminPanelSession } from '@/server/adminPanelAuth';
import { handle, json, readJsonBody } from '@/server/http';
import { simulateBalls } from '@/server/services/ballService';
import { analyzePendingNews, refreshNews, requeueFallbackNews } from '@/server/services/newsService';
import { DEMO_MATCH_ID } from '@/server/services/seed';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const actionSchema = z.object({
  action: z.enum(['simulate_1', 'simulate_6', 'requeue_news', 'refresh_news']),
});

export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    requireAdminPanelSession(req);
    const { action } = actionSchema.parse(await readJsonBody(req));

    if (action === 'simulate_1' || action === 'simulate_6') {
      const count = action === 'simulate_6' ? 6 : 1;
      const results = await simulateBalls(DEMO_MATCH_ID, count);
      const last = results[results.length - 1];
      return json({
        ok: true,
        action,
        count: results.length,
        lastSeq: last?.ball.seq ?? null,
        score: last?.ball.score ?? null,
      });
    }

    if (action === 'requeue_news') {
      const requeued = await requeueFallbackNews();
      const analyzed = requeued > 0 ? await analyzePendingNews(6) : 0;
      return json({ ok: true, action, requeued, analyzed });
    }

    const refreshed = await refreshNews();
    return json({ ok: true, action, refreshed });
  });
}
