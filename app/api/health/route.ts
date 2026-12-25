import { handle, json } from '@/server/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  return handle(() => json({ status: 'ok' }));
}
