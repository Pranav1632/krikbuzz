import { handle, json, readJsonBody } from '@/server/http';
import { askMatch } from '@/server/services/askService';
import { askSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/matches/:id/ask {question} (public) -> 200 {answer}
 * Grounded in stored match facts only; unsupported questions get a canonical refusal.
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const input = askSchema.parse(await readJsonBody(req));
    const answer = await askMatch(matchId, input.question);
    return json({ answer });
  });
}
