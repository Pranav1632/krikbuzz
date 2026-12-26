import { describe, expect, it } from 'vitest';
import { CircuitBreaker, CircuitOpenError, SingleFlightCache } from '../server/live/cache';

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (err: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('SingleFlightCache', () => {
  it('serves fresh entries from memory without calling the loader again', async () => {
    let now = 1000;
    const cache = new SingleFlightCache<string>({ freshMs: 500, staleMs: 5000, now: () => now });
    let calls = 0;
    const loader = async (): Promise<string> => {
      calls += 1;
      return `value-${calls}`;
    };

    const first = await cache.get('a', loader);
    expect(first).toMatchObject({ value: 'value-1', outcome: 'miss', coalesced: false, ageMs: 0 });

    now += 200;
    const second = await cache.get('a', loader);
    expect(second).toMatchObject({ value: 'value-1', outcome: 'fresh', coalesced: false, ageMs: 200 });
    expect(calls).toBe(1);

    const stats = cache.getStats();
    expect(stats.misses).toBe(1);
    expect(stats.hits).toBe(1);
    expect(stats.upstreamCalls).toBe(1);
  });

  it('collapses concurrent misses for the same key into ONE upstream call (stampede protection)', async () => {
    const cache = new SingleFlightCache<string>({ freshMs: 1000, staleMs: 5000 });
    const gate = deferred<string>();
    let calls = 0;
    const loader = (): Promise<string> => {
      calls += 1;
      return gate.promise;
    };

    const pending = [cache.get('hot', loader), cache.get('hot', loader), cache.get('hot', loader)];
    // Let the first caller register the in-flight entry before the others join.
    await Promise.resolve();
    gate.resolve('shared');

    const results = await Promise.all(pending);
    expect(calls).toBe(1);
    expect(results.map((r) => r.value)).toEqual(['shared', 'shared', 'shared']);
    expect(results.filter((r) => r.coalesced).length).toBe(2);
    expect(cache.getStats().coalesced).toBe(2);
    expect(cache.getStats().upstreamCalls).toBe(1);
  });

  it('does not block different keys on each other', async () => {
    const cache = new SingleFlightCache<string>({ freshMs: 1000, staleMs: 5000 });
    const slow = deferred<string>();
    const fast = await cache.get('fast', async () => 'quick');
    const slowPending = cache.get('slow', () => slow.promise);
    expect(fast.value).toBe('quick');
    slow.resolve('later');
    expect((await slowPending).value).toBe('later');
  });

  it('serves the last good value (stale) when a refresh fails inside the stale window', async () => {
    let now = 0;
    const breaker = new CircuitBreaker(3, 10_000, () => now);
    const cache = new SingleFlightCache<string>({ freshMs: 100, staleMs: 1000, breaker, now: () => now });
    await cache.get('k', async () => 'good');

    now = 500;
    const stale = await cache.get('k', async () => {
      throw new Error('upstream 503');
    });
    expect(stale).toMatchObject({ value: 'good', outcome: 'stale', coalesced: false, ageMs: 500 });
    expect(cache.getStats().staleServed).toBe(1);
    expect(cache.getStats().upstreamErrors).toBe(1);
    expect(breaker.snapshot.failures).toBe(1);
  });

  it('throws when the stale window has also expired', async () => {
    let now = 0;
    const cache = new SingleFlightCache<string>({ freshMs: 100, staleMs: 1000, now: () => now });
    await cache.get('k', async () => 'good');
    now = 2000;
    await expect(
      cache.get('k', async () => {
        throw new Error('down');
      }),
    ).rejects.toThrow('down');
  });
});

describe('CircuitBreaker', () => {
  it('opens after the failure threshold, fails fast, then allows a single half-open probe', async () => {
    let now = 0;
    const breaker = new CircuitBreaker(2, 5000, () => now);
    let calls = 0;
    let healthy = false;
    const cache = new SingleFlightCache<string>({ freshMs: 10, staleMs: 50, breaker, now: () => now });
    const loader = async (): Promise<string> => {
      calls += 1;
      if (!healthy) throw new Error('upstream down');
      return 'recovered';
    };

    // Two failed upstream calls trip the breaker.
    await expect(cache.get('x', loader)).rejects.toThrow('upstream down');
    now = 20;
    await expect(cache.get('x', loader)).rejects.toThrow('upstream down');
    expect(breaker.snapshot.state).toBe('open');
    expect(calls).toBe(2);

    // While open, requests fail fast without touching upstream.
    now = 30;
    await expect(cache.get('x', loader)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(calls).toBe(2);

    // After the cooldown the breaker is half-open: exactly one probe is allowed through.
    now = 6000;
    expect(breaker.snapshot.state).toBe('half-open');
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
    breaker.recordSuccess();
    expect(breaker.snapshot.state).toBe('closed');

    // The cache path closes cleanly once upstream recovers.
    healthy = true;
    now = 7000;
    const result = await cache.get('x', loader);
    expect(result.value).toBe('recovered');
    expect(breaker.snapshot.state).toBe('closed');
    expect(cache.getStats().upstreamCalls).toBeGreaterThanOrEqual(1);
  });

  it('re-opens immediately when the half-open probe fails', () => {
    let now = 0;
    const breaker = new CircuitBreaker(1, 1000, () => now);
    breaker.recordFailure();
    expect(breaker.snapshot.state).toBe('open');
    now = 1500;
    expect(breaker.tryAcquire()).toBe(true); // half-open trial
    breaker.recordFailure();
    expect(breaker.snapshot.state).toBe('open');
    expect(breaker.snapshot.retryInMs).toBe(1000);
  });

  it('serves stale data while the breaker is open (no upstream hammering)', async () => {
    let now = 0;
    const breaker = new CircuitBreaker(1, 10_000, () => now);
    const cache = new SingleFlightCache<string>({ freshMs: 100, staleMs: 60_000, breaker, now: () => now });
    await cache.get('m', async () => 'last-good');
    now = 200;
    await cache.get('m', async () => {
      throw new Error('boom');
    });
    expect(breaker.snapshot.state).toBe('open');

    now = 300;
    let upstreamHits = 0;
    const served = await cache.get('m', async () => {
      upstreamHits += 1;
      return 'fresh';
    });
    expect(served.value).toBe('last-good');
    expect(served.outcome).toBe('stale');
    expect(upstreamHits).toBe(0);
  });
});

describe('SingleFlightCache eviction + seeding', () => {
  it('honours maxEntries and supports direct seeding from a durable snapshot', async () => {
    let now = 1000;
    const cache = new SingleFlightCache<string>({ freshMs: 1000, staleMs: 5000, maxEntries: 2, now: () => now });
    cache.set('a', 'A');
    now = 1100;
    cache.set('b', 'B');
    // Touch "a" later so "b" becomes the least recently used entry.
    now = 1200;
    await cache.get('a', async () => 'never');
    now = 1300;
    cache.set('c', 'C');
    expect(cache.peek('a')?.value).toBe('A');
    expect(cache.peek('b')).toBeNull();
    expect(cache.peek('c')?.value).toBe('C');
    expect(cache.getStats().upstreamCalls).toBe(0);
  });
});
