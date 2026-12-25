import { handle, json } from '@/server/http';
import { getMatchDetail } from '@/server/services/matchService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/** GET /api/matches/:id -> {match} with state, recent balls and innings summaries. */
export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const match = await getMatchDetail(decodeURIComponent(id));
    return json({ match });
  });
}
