import { withAuth } from '@/server/auth';
import { ApiError, handle, json, readJsonBody } from '@/server/http';
import { subscribePush } from '@/server/services/pushService';
import { pushSubscriptionSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/push/subscribe (Bearer) { endpoint, keys: { p256dh, auth } }
 * (also accepts { subscription: { endpoint, keys } } — the raw PushSubscription.toJSON() shape)
 * 201 { ok: true, subscription: { id, endpoint } } | 400 validation | 401 auth | 503 PUSH_NOT_CONFIGURED
 */
export const POST = withAuth(async (req, _ctx, user) => {
  return handle(async () => {
    const raw = await readJsonBody(req);
    const candidate =
      raw && typeof raw === 'object' && 'subscription' in raw
        ? (raw as { subscription?: unknown }).subscription
        : raw;
    const parsed = pushSubscriptionSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ApiError(400, 'VALIDATION_ERROR', issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid subscription.');
    }
    const subscription = await subscribePush(user.id, parsed.data);
    return json({ ok: true, subscription }, { status: 201 });
  });
});
