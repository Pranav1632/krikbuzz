import { withOptionalAuth } from '@/server/auth';
import { handle, json } from '@/server/http';
import { getLeaderboard } from '@/server/services/predictionService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/matches/:id/leaderboard (optional Bearer) -> {leaderboard, me?}
 * Ranked by points DESC, exact hits DESC, scored count DESC (DENSE_RANK).
 * With a valid Bearer token the caller also gets their own `me` row.
 */
export const GET = withOptionalAuth<Ctx>(async (_req, ctx, user) => {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const payload = await getLeaderboard(matchId, user ? { id: user.id, name: user.name } : null);
    return json(payload);
  });
});
