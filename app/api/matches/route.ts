import { handle, json } from '@/server/http';
import { listMatchSummaries } from '@/server/services/matchService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/matches -> {matches: [...]} (live match summaries + current prediction window). */
export async function GET(): Promise<Response> {
  return handle(async () => {
    const matches = await listMatchSummaries();
    return json({ matches });
  });
}
