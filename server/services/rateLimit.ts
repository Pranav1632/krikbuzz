import { getRedis } from '../redis';
import { ApiError } from '../http';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimitConfig {
  limit: number;
  windowMs: number;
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

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = (process.env[name] ?? '').trim();
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function checkMemory(key: string, now: number, limit: number, windowMs: number): RateLimitResult {
  const map = memory();
  const windowStart = now - windowMs;
  const hits = (map.get(key) ?? []).filter((t) => t > windowStart);
  if (hits.length >= limit) {
    map.set(key, hits);
    const retryMs = hits[0] + windowMs - now;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)) };
  }
  hits.push(now);
  map.set(key, hits);
  // Opportunistic cleanup so one-off keys (IPs, emails) do not accumulate forever.
  if (map.size > 5000) {
    for (const [existingKey, timestamps] of map) {
      if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= windowStart) {
        map.delete(existingKey);
      }
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export interface RateLimitInput {
  /** Full Redis/memory key, e.g. `krikbuzz:rl:chat:demo:<userId>`. */
  key: string;
  limit: number;
  windowMs: number;
  now?: number;
}

/**
 * Generic sliding-window rate limiter: at most `limit` attempts per `windowMs` for `key`.
 * Uses an atomic Redis Lua script (sorted set) when Redis is available and shared across
 * cluster workers; falls back to an in-process map otherwise (dev/tests).
 */
export async function checkRateLimit(input: RateLimitInput): Promise<RateLimitResult> {
  const now = input.now ?? Date.now();
  const { key, limit, windowMs } = input;
  if (limit <= 0) return { allowed: true, retryAfterSeconds: 0 };
  const redis = getRedis();
  if (redis) {
    try {
      const raw = (await redis.eval(
        LUA_SLIDING_WINDOW,
        1,
        key,
        String(now),
        String(windowMs),
        String(limit),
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
  return checkMemory(key, now, limit, windowMs);
}

// ── Per-feature policies (env-tunable; read lazily so tests can override) ─────────────────

export function getAskRateConfig(): RateLimitConfig {
  return {
    limit: envInt('ASK_RATE_LIMIT', 12, 1, 10_000),
    windowMs: envInt('ASK_RATE_WINDOW_MS', 60_000, 1000, 24 * 60 * 60 * 1000),
  };
}

export function getLoginRateConfig(): RateLimitConfig {
  return {
    limit: envInt('LOGIN_RATE_LIMIT', 10, 1, 10_000),
    windowMs: envInt('LOGIN_RATE_WINDOW_MS', 60_000, 1000, 24 * 60 * 60 * 1000),
  };
}

export function getSignupRateConfig(): RateLimitConfig {
  return {
    limit: envInt('SIGNUP_RATE_LIMIT', 5, 1, 10_000),
    windowMs: envInt('SIGNUP_RATE_WINDOW_MS', 10 * 60_000, 1000, 24 * 60 * 60 * 1000),
  };
}

/**
 * Sliding-window chat rate limit: 5 messages per 10 seconds per user per match.
 * Every attempt that reaches this check counts (allowed or blocked by moderation).
 */
export async function checkChatRateLimit(
  userId: string,
  matchId: string,
  now: number = Date.now(),
): Promise<RateLimitResult> {
  return checkRateLimit({
    key: `krikbuzz:rl:chat:${matchId}:${userId}`,
    limit: CHAT_RATE_LIMIT,
    windowMs: CHAT_RATE_WINDOW_MS,
    now,
  });
}

/** Ask is public: limit per client IP (or caller-supplied identity) to protect the LLM budget. */
export async function checkAskRateLimit(identity: string, now: number = Date.now()): Promise<RateLimitResult> {
  const { limit, windowMs } = getAskRateConfig();
  return checkRateLimit({ key: `krikbuzz:rl:ask:${identity}`, limit, windowMs, now });
}

/** Login brute-force protection: per client IP + email pair. */
export async function checkLoginRateLimit(
  ip: string,
  email: string,
  now: number = Date.now(),
): Promise<RateLimitResult> {
  const { limit, windowMs } = getLoginRateConfig();
  return checkRateLimit({ key: `krikbuzz:rl:login:${ip}:${email}`, limit, windowMs, now });
}

/** Signup abuse protection: per client IP. */
export async function checkSignupRateLimit(ip: string, now: number = Date.now()): Promise<RateLimitResult> {
  const { limit, windowMs } = getSignupRateConfig();
  return checkRateLimit({ key: `krikbuzz:rl:signup:${ip}`, limit, windowMs, now });
}

/** Standard 429 envelope used by chat/ask/login/signup: RATE_LIMITED + Retry-After + details. */
export function rateLimitError(retryAfterSeconds: number, message: string): ApiError {
  return new ApiError(429, 'RATE_LIMITED', message, {
    headers: { 'Retry-After': String(retryAfterSeconds) },
    details: { retryAfterSeconds },
  });
}

/** Test helper. */
export function resetMemoryRateLimits(): void {
  memory().clear();
}
