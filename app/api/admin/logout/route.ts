import { buildAdminPanelClearCookie } from '@/server/adminPanelAuth';
import { json } from '@/server/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(): Promise<Response> {
  return json({ ok: true }, { headers: { 'Set-Cookie': buildAdminPanelClearCookie() } });
}
