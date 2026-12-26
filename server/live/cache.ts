// In-process read-through cache with request collapsing (single-flight), stale-on-error and a
// circuit breaker — the small-scale version of the pattern Cricinfo/Cricbuzz use in front of
// their scoring feeds:
//   * a fresh TTL serves the hot path from memory (L1),
//   * concurrent misses for the same key share ONE upstream request (stampede protection),
//   * a stale window keeps serving the last good payload while the breaker is open,
//   * the breaker stops hammering a failing upstream and probes with a single half-open request.
//
// The cache is deliberately dependency-free and generic so it can be unit tested without network.

export type CacheOutcome = 'fresh' | 'stale' | 'miss';

export interface CacheResult<T> {
  value: T;
  /** How the value was obtained: memory-fresh, memory-stale after an upstream failure, or a miss. */
  outcome: CacheOutcome;
  /** True when this caller joined another caller's in-flight upstream request. */
  coalesced: boolean;
  ageMs: number;
}

export interface CacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  staleServed: number;
  errors: number;
  upstreamCalls: number;
  upstreamErrors: number;
  totalUpstreamMs: number;
}

export interface SingleFlightCacheOptions {
  freshMs: number;
  /** How long a last-good value stays usable after an upstream failure. */
  staleMs: number;
  maxEntries?: number;
  breaker?: CircuitBreaker;
  now?: () => number;
}

interface Entry<T> {
  value: T;
  loadedAt: number;
  lastAccessAt: number;
}

interface Inflight<T> {
  promise: Promise<T>;
  startedAt: number;
}

export class CircuitOpenError extends Error {
  constructor(message = 'Upstream circuit breaker is open') {
    super(message);
    this.name = 'CircuitOpenError';
  }
}

export class CircuitBreaker {
  private state: 'closed' | 'open' | 'half-open' = 'closed';
  private failures = 0;
  private openedAt = 0;
  private trialInFlight = false;

  constructor(
    readonly failureThreshold = 4,
    readonly cooldownMs = 15_000,
    private readonly now: () => number = Date.now,
  ) {}

  get status(): 'closed' | 'open' | 'half-open' {
    if (this.state === 'open' && this.now() - this.openedAt >= this.cooldownMs) {
      this.state = 'half-open';
      this.trialInFlight = false;
    }
    return this.state;
  }

  get isOpen(): boolean {
    return this.status === 'open';
  }

  get snapshot(): { state: 'closed' | 'open' | 'half-open'; failures: number; retryInMs: number } {
    const status = this.status;
    return {
      state: status,
      failures: this.failures,
      retryInMs: status === 'open' ? Math.max(0, this.openedAt + this.cooldownMs - this.now()) : 0,
    };
  }

  /** Returns true when a request may go upstream now (reserves the half-open trial slot). */
  tryAcquire(): boolean {
    const status = this.status;
    if (status === 'closed') return true;
    if (status === 'open') return false;
    // half-open: let exactly one probe through; others fail fast until it settles.
    if (this.trialInFlight) return false;
    this.trialInFlight = true;
    return true;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.state = 'closed';
    this.trialInFlight = false;
  }

  recordFailure(): void {
    if (this.state === 'half-open') {
      this.state = 'open';
      this.openedAt = this.now();
      this.trialInFlight = false;
      return;
    }
    this.failures += 1;
    if (this.failures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = this.now();
    }
  }

  reset(): void {
    this.state = 'closed';
    this.failures = 0;
    this.openedAt = 0;
    this.trialInFlight = false;
  }
}

export class SingleFlightCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly inflight = new Map<string, Inflight<T>>();
  private readonly stats: CacheStats = {
    hits: 0,
    misses: 0,
    coalesced: 0,
    staleServed: 0,
    errors: 0,
    upstreamCalls: 0,
    upstreamErrors: 0,
    totalUpstreamMs: 0,
  };
  private readonly freshMs: number;
  private readonly staleMs: number;
  private readonly maxEntries: number;
  private readonly breaker: CircuitBreaker | null;
  private readonly now: () => number;

  constructor(options: SingleFlightCacheOptions) {
    this.freshMs = Math.max(0, options.freshMs);
    this.staleMs = Math.max(this.freshMs, options.staleMs);
    this.maxEntries = options.maxEntries ?? 64;
    this.breaker = options.breaker ?? null;
    this.now = options.now ?? Date.now;
  }

  /** Current breaker snapshot (null when no breaker was configured). */
  get breakerState(): { state: 'closed' | 'open' | 'half-open'; failures: number; retryInMs: number } | null {
    return this.breaker ? this.breaker.snapshot : null;
  }

  getStats(): CacheStats {
    return { ...this.stats };
  }

  resetStats(): void {
    this.stats.hits = 0;
    this.stats.misses = 0;
    this.stats.coalesced = 0;
    this.stats.staleServed = 0;
    this.stats.errors = 0;
    this.stats.upstreamCalls = 0;
    this.stats.upstreamErrors = 0;
    this.stats.totalUpstreamMs = 0;
  }

  peek(key: string): { value: T; ageMs: number } | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    return { value: entry.value, ageMs: Math.max(0, this.now() - entry.loadedAt) };
  }

  /**
   * Callers that serve a stale value straight from `peek()` (stale-while-revalidate) report
   * it here so `stats.staleServed` accounts for every stale response, not just error fallbacks.
   */
  markStaleServed(): void {
    this.stats.staleServed += 1;
  }

  /** Stores a value directly (used when seeding from a durable snapshot). */
  set(key: string, value: T, loadedAt = this.now()): void {
    this.entries.set(key, { value, loadedAt, lastAccessAt: this.now() });
    this.evictIfNeeded();
  }

  clear(): void {
    this.entries.clear();
    this.inflight.clear();
  }

  /**
   * Read-through lookup.
   *  - Fresh entry (age <= freshMs)  -> returned without touching `loader`.
   *  - Fresh miss with same key in flight -> joins that promise (`coalesced: true`).
   *  - Otherwise runs `loader`; on failure falls back to a last-good value within staleMs.
   */
  async get(key: string, loader: () => Promise<T>): Promise<CacheResult<T>> {
    return this.getWithOptions(key, loader, {});
  }

  async getWithOptions(
    key: string,
    loader: () => Promise<T>,
    opts: { freshMs?: number; staleMs?: number },
  ): Promise<CacheResult<T>> {
    const freshMs = opts.freshMs ?? this.freshMs;
    const staleMs = Math.max(freshMs, opts.staleMs ?? this.staleMs);
    const now = this.now();
    const entry = this.entries.get(key);
    const ageMs = entry ? Math.max(0, now - entry.loadedAt) : 0;
    if (entry && ageMs <= freshMs) {
      entry.lastAccessAt = now;
      this.stats.hits += 1;
      return { value: entry.value, outcome: 'fresh', coalesced: false, ageMs };
    }

    const existing = this.inflight.get(key);
    if (existing) {
      this.stats.coalesced += 1;
      try {
        const value = await existing.promise;
        return { value, outcome: 'miss', coalesced: true, ageMs: Math.max(0, this.now() - existing.startedAt) };
      } catch {
        // The leader failed; the leader itself handled stale fallback. Try to serve stale here too.
        if (entry && this.now() - entry.loadedAt <= staleMs) {
          this.stats.staleServed += 1;
          return {
            value: entry.value,
            outcome: 'stale',
            coalesced: true,
            ageMs: Math.max(0, this.now() - entry.loadedAt),
          };
        }
        throw new CircuitOpenError('Upstream request failed');
      }
    }

    if (this.breaker && !this.breaker.tryAcquire()) {
      if (entry && this.now() - entry.loadedAt <= staleMs) {
        this.stats.staleServed += 1;
        return {
          value: entry.value,
          outcome: 'stale',
          coalesced: false,
          ageMs: Math.max(0, this.now() - entry.loadedAt),
        };
      }
      this.stats.errors += 1;
      throw new CircuitOpenError();
    }

    this.stats.misses += 1;
    const startedAt = this.now();
    const loadPromise = (async () => {
      this.stats.upstreamCalls += 1;
      try {
        const value = await loader();
        const loadedAt = this.now();
        this.stats.totalUpstreamMs += Math.max(0, loadedAt - startedAt);
        this.entries.set(key, { value, loadedAt, lastAccessAt: loadedAt });
        this.evictIfNeeded();
        this.breaker?.recordSuccess();
        return value;
      } catch (err) {
        this.stats.upstreamErrors += 1;
        this.stats.totalUpstreamMs += Math.max(0, this.now() - startedAt);
        this.breaker?.recordFailure();
        throw err;
      }
    })();
    this.inflight.set(key, { promise: loadPromise, startedAt });

    try {
      const value = await loadPromise;
      return { value, outcome: 'miss', coalesced: false, ageMs: 0 };
    } catch (err) {
      this.stats.errors += 1;
      if (entry && this.now() - entry.loadedAt <= staleMs) {
        this.stats.staleServed += 1;
        return {
          value: entry.value,
          outcome: 'stale',
          coalesced: false,
          ageMs: Math.max(0, this.now() - entry.loadedAt),
        };
      }
      throw err;
    } finally {
      this.inflight.delete(key);
    }
  }

  /** Starts refreshing a key in the background when it exists and is older than freshMs. */
  revalidate(key: string, loader: () => Promise<T>): void {
    const entry = this.entries.get(key);
    if (!entry || this.inflight.has(key)) return;
    if (this.now() - entry.loadedAt <= this.freshMs) return;
    void this.get(key, loader).catch(() => undefined);
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestAccess = Number.POSITIVE_INFINITY;
      for (const [key, entry] of this.entries) {
        if (entry.lastAccessAt < oldestAccess) {
          oldestAccess = entry.lastAccessAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      this.entries.delete(oldestKey);
    }
  }
}

export const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export interface FetchTextOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
}

/** Small fetch wrapper with a hard timeout, browser-like defaults and non-2xx rejection. */
export async function fetchText(url: string, options: FetchTextOptions = {}): Promise<string> {
  const timeoutMs = Math.max(500, options.timeoutMs ?? 8000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': UPSTREAM_USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-IN,en;q=0.9',
        ...(options.headers ?? {}),
      },
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Upstream ${url} responded with HTTP ${res.status}`);
    }
    return await res.text();
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      throw new Error(`Upstream ${url} timed out after ${timeoutMs} ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
