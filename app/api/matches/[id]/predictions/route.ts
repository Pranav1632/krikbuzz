import { withAuth } from '@/server/auth';
import { query } from '@/server/db';
import { ApiError, handle, json, readJsonBody } from '@/server/http';
import { submitPrediction } from '@/server/services/predictionService';
import { predictionSchema } from '@/server/validation';
import type { Bucket } from '@/server/domain/cricket';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/** POST /api/matches/:id/predictions {innings, over, bucket} (Bearer) -> 201 {prediction}. */
export const POST = withAuth<Ctx>(async (req, ctx, user) => {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const input = predictionSchema.parse(await readJsonBody(req));
    const prediction = await submitPrediction(user.id, matchId, input);
    return json({ prediction }, { status: 201 });
  });
});

interface MyPredictionRow {
  id: number | string;
  cycle: number;
  innings: number;
  over: number;
  bucket: Bucket;
  status: string;
  runs: number | null;
  points: number | null;
  created_at: Date | string;
  scored_at: Date | string | null;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** GET /api/matches/:id/predictions (Bearer) -> {predictions: my recent predictions, newest first}. */
export const GET = withAuth<Ctx>(async (_req, ctx, user) => {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const exists = await query(`SELECT 1 FROM matches WHERE id = $1`, [matchId]);
    if ((exists.rowCount ?? 0) === 0) {
      throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
    }
    const result = await query<MyPredictionRow>(
      `SELECT id, cycle, innings, over, bucket, status, runs, points, created_at, scored_at
       FROM predictions
       WHERE match_id = $1 AND user_id = $2
       ORDER BY cycle DESC, innings DESC, over DESC, id DESC
       LIMIT 40`,
      [matchId, user.id],
    );
    const predictions = result.rows.map((row) => ({
      id: Number(row.id),
      cycle: Number(row.cycle),
      innings: Number(row.innings),
      over: Number(row.over),
      bucket: row.bucket,
      status: row.status,
      runs: row.runs === null ? null : Number(row.runs),
      points: row.points === null ? null : Number(row.points),
      createdAt: toIso(row.created_at),
      scoredAt: row.scored_at ? toIso(row.scored_at) : null,
    }));
    return json({ predictions });
  });
});
