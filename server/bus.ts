import { Redis } from 'ioredis';
import { INSTANCE_ID } from './config';
import { redisEnabled } from './redis';

/** Any realtime event. Ball events are flat: {type:'ball', seq, runs, ...}. */
export type RealtimeEvent = { type: string; [key: string]: unknown };

export interface EventBus {
  readonly kind: 'local' | 'redis';
  /** Fan the event out to local subscribers immediately, then to other workers via the bus. */
  publish(event: RealtimeEvent): void;
  subscribe(handler: (event: RealtimeEvent) => void): () => void;
  close(): Promise<void>;
}

type Handler = (event: RealtimeEvent) => void;

/** Single-process bus for tests and local runs without Redis. */
export class LocalBus implements EventBus {
  readonly kind = 'local' as const;
  private handlers = new Set<Handler>();

  publish(event: RealtimeEvent): void {
    this.dispatch(event);
  }

  subscribe(handler: Handler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.handlers.clear();
  }

  private dispatch(event: RealtimeEvent): void {
    for (const handler of this.handlers) {
      try {
        handler(event);
      } catch (err) {
        console.error('[bus] local handler failed:', err);
      }
    }
  }
}

/**
 * Redis pub/sub bus. `publish` delivers locally first (local-first: lowest latency for
 * clients on the worker that committed the ball) and then publishes an envelope tagged with
 * this worker's origin id; other workers ignore their own echo and fan out to their clients.
 */
export class RedisBus implements EventBus {
  readonly kind = 'redis' as const;
  private handlers = new Set<Handler>();
  private pub: Redis;
  private sub: Redis;
  private readonly channel = 'krikbuzz:events';
  private lastErrorLog = 0;

  constructor(private readonly origin: string = INSTANCE_ID, url = process.env.REDIS_URL as string) {
    this.pub = new Redis(url, {
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      retryStrategy: (times) => Math.min(250 * times, 2000),
    });
    this.sub = new Redis(url, {
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      retryStrategy: (times) => Math.min(250 * times, 2000),
    });
    this.pub.on('error', (err) => this.logError(err));
    this.sub.on('error', (err) => this.logError(err));
    this.sub.on('message', (channel: string, raw: string) => {
      if (channel !== this.channel) return;
      try {
        const envelope = JSON.parse(raw) as { origin?: string; event?: RealtimeEvent };
        if (!envelope.event || envelope.origin === this.origin) return;
        this.dispatch(envelope.event);
      } catch (err) {
        console.error('[bus] bad envelope:', err);
      }
    });
    void this.sub.subscribe(this.channel).catch((err) => this.logError(err));
  }

  publish(event: RealtimeEvent): void {
    this.dispatch(event);
    try {
      const envelope = JSON.stringify({ origin: this.origin, event });
      void this.pub.publish(this.channel, envelope).catch((err) => this.logError(err));
    } catch (err) {
      this.logError(err);
    }
  }

  subscribe(handler: Handler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.handlers.clear();
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }

  private dispatch(event: RealtimeEvent): void {
    for (const handler of this.handlers) {
      try {
        handler(event);
      } catch (err) {
        console.error('[bus] handler failed:', err);
      }
    }
  }

  private logError(err: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorLog > 5000) {
      this.lastErrorLog = now;
      console.error('[bus] redis error:', err instanceof Error ? err.message : String(err));
    }
  }
}

const globalForBus = globalThis as unknown as { __kbBus?: EventBus };

export function getBus(): EventBus {
  if (!globalForBus.__kbBus) {
    globalForBus.__kbBus = redisEnabled() ? new RedisBus() : new LocalBus();
  }
  return globalForBus.__kbBus;
}

export async function resetBus(): Promise<void> {
  if (globalForBus.__kbBus) {
    const bus = globalForBus.__kbBus;
    globalForBus.__kbBus = undefined;
    await bus.close().catch(() => undefined);
  }
}
