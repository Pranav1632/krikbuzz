import { getBus } from '../bus';
import { query } from '../db';
import { ApiError } from '../http';
import { matchExists } from './matchService';
import { moderateChatMessage } from './moderation';
import { checkChatRateLimit } from './rateLimit';

export interface ChatMessageDTO {
  id: number;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

interface ChatRow {
  id: number | string;
  user_id: string;
  name: string;
  text: string;
  created_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export const CHAT_MAX_LENGTH = 300;

/**
 * Pipeline order (deliberate):
 * auth (route) -> validation (route) -> match exists -> rate limit (429) -> moderation (422)
 * -> persist -> broadcast chat event. All attempts that pass validation count toward the limit.
 */
export async function postChatMessage(input: {
  matchId: string;
  user: { id: string; name: string };
  text: string;
}): Promise<ChatMessageDTO> {
  const { matchId, user } = input;
  const text = input.text.trim().replace(/\s+/g, ' ');
  if (!text || text.length > CHAT_MAX_LENGTH) {
    throw new ApiError(400, 'VALIDATION_ERROR', `Message must be 1-${CHAT_MAX_LENGTH} characters.`);
  }

  if (!(await matchExists(matchId))) {
    throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
  }

  const limit = await checkChatRateLimit(user.id, matchId);
  if (!limit.allowed) {
    throw new ApiError(
      429,
      'RATE_LIMITED',
      `Slow down — at most 5 messages every 10 seconds. Try again in ${limit.retryAfterSeconds}s.`,
      {
        headers: { 'Retry-After': String(limit.retryAfterSeconds) },
        details: { retryAfterSeconds: limit.retryAfterSeconds },
      },
    );
  }

  const verdict = await moderateChatMessage({ matchId, userId: user.id, text });
  if (verdict.blocked) {
    throw new ApiError(
      422,
      'MESSAGE_BLOCKED',
      'Your message was blocked by chat moderation. Please keep the chat respectful.',
      { details: { category: verdict.category } },
    );
  }

  const inserted = await query<{ id: number | string; created_at: Date | string }>(
    `INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, created_at`,
    [matchId, user.id, text],
  );
  const row = inserted.rows[0];

  const message: ChatMessageDTO = {
    id: Number(row.id),
    userId: user.id,
    name: user.name,
    text,
    createdAt: toIso(row.created_at),
  };

  getBus().publish({ type: 'chat', matchId, message });

  return message;
}

export async function getRecentChat(matchId: string, limit = 50): Promise<ChatMessageDTO[]> {
  if (!(await matchExists(matchId))) {
    throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
  }
  const safeLimit = Math.min(200, Math.max(1, limit));
  const result = await query<ChatRow>(
    `SELECT * FROM (
       SELECT c.id, c.user_id, u.name, c.text, c.created_at
       FROM chat_messages c
       JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1
       ORDER BY c.id DESC
       LIMIT $2
     ) recent
     ORDER BY id ASC`,
    [matchId, safeLimit],
  );
  return result.rows.map((row) => ({
    id: Number(row.id),
    userId: row.user_id,
    name: row.name,
    text: row.text,
    createdAt: toIso(row.created_at),
  }));
}
