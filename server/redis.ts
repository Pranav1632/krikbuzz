import { Redis } from 'ioredis';

const globalForRedis = globalThis as unknown as {
  __kbRedis?: Redis;
  __kbRedisLastErrorLog?: number;
};

export function redisEnabled(): boolean {
  return Boolean(process.env.REDIS_URL && process.env.REDIS_URL.trim() !== '') &&
    process.env.BUS_MODE !== 'local';
}

function logRedisError(err: unknown): void {
  const now = Date.now();
  if (!globalForRedis.__kbRedisLastErrorLog || now - globalForRedis.__kbRedisLastErrorLog > 5000) {
    globalForRedis.__kbRedisLastErrorLog = now;
    console.error('[redis]', err instanceof Error ? err.message : String(err));
  }
}

/** Shared command connection (pub/sub uses dedicated duplicate connections). Null in test/local mode. */
export function getRedis(): Redis | null {
  if (!redisEnabled()) return null;
  if (!globalForRedis.__kbRedis) {
    const client = new Redis(process.env.REDIS_URL as string, {
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      enableOfflineQueue: false,
      retryStrategy: (times) => Math.min(250 * times, 2000),
    });
    client.on('error', logRedisError);
    globalForRedis.__kbRedis = client;
  }
  return globalForRedis.__kbRedis;
}

/**
 * Resolves true once the shared connection reports `ready`, or false on timeout.
 * Commands issued before `ready` would be rejected immediately because the client
 * runs with `enableOfflineQueue: false`, so startup callers await this first.
 */
export function waitForRedisReady(client: Redis | null, timeoutMs = 2000): Promise<boolean> {
  if (!client) return Promise.resolve(false);
  if (client.status === 'ready') return Promise.resolve(true);
  return new Promise((resolve) => {
    const cleanup = (): void => {
      clearTimeout(timer);
      client.off('ready', onReady);
    };
    const onReady = (): void => {
      cleanup();
      resolve(true);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    client.once('ready', onReady);
  });
}

export async function closeRedis(): Promise<void> {
  if (globalForRedis.__kbRedis) {
    const client = globalForRedis.__kbRedis;
    globalForRedis.__kbRedis = undefined;
    await client.quit().catch(() => undefined);
  }
}
