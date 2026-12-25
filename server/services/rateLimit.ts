import { getRedis } from '../redis';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export const CHAT_RATE_LIMIT = 5;
export const CHAT_RATE_WINDOW_MS = 10_000;

const LUA_SLIDING_WINDOW = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry = window
  if oldest[2] then
    retry = window - (now - tonumber(oldest[2]))
  end
  return {0, retry}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window + 1000)
return {1, 0}
`;

const globalForRate = globalThis as unknown as { __kbRateMemory?: Map<string, number[]> };

function memory(): Map<string, number[]> {
  if (!globalForRate.__kbRateMemory) globalForRate.__kbRateMemory = new Map();
  return globalForRate.__kbRateMemory;
}

function checkMemory(key: string, now: number): RateLimitResult {
  const map = memory();
  const windowStart = now - CHAT_RATE_WINDOW_MS;
  const hits = (map.get(key) ?? []).filter((t) => t > windowStart);
  if (hits.length >= CHAT_RATE_LIMIT) {
    map.set(key, hits);
    const retryMs = hits[0] + CHAT_RATE_WINDOW_MS - now;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)) };
  }
  hits.push(now);
  map.set(key, hits);
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Sliding-window chat rate limit: 5 messages per 10 seconds per user per match.
 * Every attempt that reaches this check counts (allowed or blocked by moderation).
 * Uses an atomic Redis Lua script when Redis is available; in-memory fallback otherwise.
 */
export async function checkChatRateLimit(
  userId: string,
  matchId: string,
  now: number = Date.now(),
): Promise<RateLimitResult> {
  const key = `krikbuzz:rl:chat:${matchId}:${userId}`;
  const redis = getRedis();
  if (redis) {
    try {
      const raw = (await redis.eval(
        LUA_SLIDING_WINDOW,
        1,
        key,
        String(now),
        String(CHAT_RATE_WINDOW_MS),
        String(CHAT_RATE_LIMIT),
        `${now}-${Math.random().toString(36).slice(2)}`,
      )) as [number | string, number | string];
      const allowed = Number(raw[0]) === 1;
      const retryMs = Number(raw[1] ?? 0);
      return {
        allowed,
        retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil(retryMs / 1000)),
      };
    } catch (err) {
      console.error(
        '[rateLimit] redis script failed, falling back to memory:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return checkMemory(key, now);
}

/** Test helper. */
export function resetMemoryRateLimits(): void {
  memory().clear();
}
