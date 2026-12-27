import { getGoogleClientId, getSupabaseAuthConfig } from '@/server/auth';
import { json } from '@/server/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/auth/google/config
 * Returns public OAuth config (Google Client ID and/or Supabase URL + anon key — none are secrets).
 */
export async function GET(): Promise<Response> {
  const clientId = getGoogleClientId();
  const supa = getSupabaseAuthConfig();
  const mode = clientId ? 'google' : supa ? 'supabase' : 'none';
  return json(
    {
      enabled: mode !== 'none',
      mode,
      clientId,
      supabaseUrl: supa?.url ?? null,
    },
    { headers: { 'Cache-Control': 'public, max-age=60' } },
  );
}
