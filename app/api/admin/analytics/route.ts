// Operator monitoring endpoint for /admin (separate from the Round 2 JWT API contract).
import { requireAdminPanelSession } from '@/server/adminPanelAuth';
import { handle, json } from '@/server/http';
import { getAdminAnalytics } from '@/server/services/analyticsService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  return handle(async () => {
    requireAdminPanelSession(req);
    const analytics = await getAdminAnalytics();
    return json({ ok: true, analytics });
  });
}
