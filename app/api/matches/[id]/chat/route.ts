import { withAuth } from '@/server/auth';
import { ApiError, handle, json, readJsonBody } from '@/server/http';
import { getRecentChat, postChatMessage } from '@/server/services/chatService';
import { chatSchema } from '@/server/validation';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/matches/:id/chat {text} (Bearer)
 * 201 {message} | 400 validation | 401 auth | 404 match | 422 MESSAGE_BLOCKED | 429 RATE_LIMITED (+ Retry-After)
 * Exactly 5 accepted attempts per rolling 10 seconds per fan per match.
 */
export const POST = withAuth<Ctx>(async (req, ctx, user) => {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const input = chatSchema.parse(await readJsonBody(req));
    const message = await postChatMessage({
      matchId,
      user: { id: user.id, name: user.name },
      text: input.text,
    });
    return json({ message }, { status: 201 });
  });
});

/** GET /api/matches/:id/chat?limit=50 -> {messages: [...]} (oldest -> newest, max 200). */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  return handle(async () => {
    const { id } = await ctx.params;
    const matchId = decodeURIComponent(id);
    const url = new URL(req.url);
    const limitRaw = url.searchParams.get('limit');
    let limit = 50;
    if (limitRaw !== null && limitRaw.trim() !== '') {
      if (!/^\d+$/.test(limitRaw.trim())) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'limit must be a positive integer.');
      }
      limit = Math.min(200, Math.max(1, Number(limitRaw)));
    }
    const messages = await getRecentChat(matchId, limit);
    return json({ messages });
  });
}
