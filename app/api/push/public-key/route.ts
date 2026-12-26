import { handle, json } from '@/server/http';
import { getVapidPublicKey, isPushEnabled } from '@/server/services/pushService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/push/public-key
 * 200 { publicKey: string | null, enabled: boolean }
 * Only the VAPID public key ever reaches the browser; the private key stays server-side.
 */
export async function GET(): Promise<Response> {
  return handle(() => json({ publicKey: getVapidPublicKey(), enabled: isPushEnabled() }));
}
