import { withAuth } from '@/server/auth';
import { handle, json, readJsonBody } from '@/server/http';
import { unsubscribePush } from '@/server/services/pushService';
import { pushUnsubscribeSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/push/unsubscribe (Bearer) { endpoint }
 * 200 { ok: true, removed: boolean } | 400 validation | 401 auth
 */
export const POST = withAuth(async (req, _ctx, user) => {
  return handle(async () => {
    const { endpoint } = pushUnsubscribeSchema.parse(await readJsonBody(req));
    const removed = await unsubscribePush(user.id, endpoint);
    return json({ ok: true, removed });
  });
});
