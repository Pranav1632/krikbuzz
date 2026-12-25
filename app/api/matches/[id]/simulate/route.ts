import { withAdmin } from '@/server/auth';
import { ApiError, handle, json } from '@/server/http';
import { simulateBalls } from '@/server/services/ballService';
import { simulateSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/matches/:id/simulate (admin JWT only) {count?}
 * 401 without a valid token, 403 for a fan token.
 * Body is optional; count 1..20 (default 1).
 *   count = 1 -> {ball}
 *   count > 1 -> {ball: last, balls: [...]}
 */
export const POST = withAdmin<Ctx>(async (req, ctx) => {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);

    const raw = await req.text();
    let body: unknown = {};
    if (raw.trim() !== '') {
      try {
        body = JSON.parse(raw);
      } catch {
        throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
      }
    }
    const { count = 1 } = simulateSchema.parse(body ?? {});

    const results = await simulateBalls(matchId, count);
    if (count === 1) {
      return json({ ball: results[0].ball });
    }
    return json({ ball: results[results.length - 1].ball, balls: results.map((r) => r.ball) });
  });
});
