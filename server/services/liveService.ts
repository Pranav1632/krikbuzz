// Real live-score service backed by Cricbuzz.
//
// Fast path (per worker):
//   route/page -> SingleFlightCache (L1, fresh ~1.8 s, stale ~6 h) -> Cricbuzz fetch
//                 -> every change is mirrored to Postgres `live_matches` (durable snapshot +
//                    change_seq diff counter) and served from there if the upstream is down.
// A single poller loop keeps the live list warm every ~2.5 s (the pattern Cricbuzz/Cricinfo
// use: poll upstream, diff, fan out to clients). All state lives on `globalThis` so the
// custom server's poller and Next.js route handlers share one cache in the same process.

import { getBus } from '../bus';
import { isFeedPollerWorker } from '../config';
import { query } from '../db';
import { ApiError } from '../http';
import { CircuitBreaker, SingleFlightCache, type CacheOutcome, type CacheStats } from '../live/cache';
import {
  fetchCricbuzzLive,
  fetchCricbuzzMatch,
  type CbLiveMatch,
  type CbMatchDetail,
} from '../providers/cricbuzz';
import { getRedis } from '../redis';

export type LiveMatch = CbLiveMatch;
export type LiveMatchDetail = CbMatchDetail;

export interface LiveMeta {
  source: 'cricbuzz';
  servedAt: number;
  fetchedAt: number | null;
  cache: CacheOutcome | 'snapshot' | 'empty';
  cacheAgeMs: number;
  stale: boolean;
  pollIntervalMs: number;
  stats: CacheStats;
  breaker: { state: 'closed' | 'open' | 'half-open'; failures: number; retryInMs: number } | null;
  lastError: string | null;
  lastSuccessAt: number | null;
}

export interface LiveMatchesPayload {
  matches: LiveMatch[];
  meta: LiveMeta;
}

export interface LiveMatchDetailPayload {
  match: LiveMatchDetail;
  meta: LiveMeta;
}

interface LiveRuntime {
  freshMs: number;
  staleMs: number;
  pollMs: number;
  listBreaker: CircuitBreaker;
  detailBreaker: CircuitBreaker;
  listCache: SingleFlightCache<LiveMatch[]>;
  detailCache: SingleFlightCache<LiveMatchDetail>;
  lastError: string | null;
  lastSuccessAt: number | null;
  lastListFetchedAt: number | null;
  timer: NodeJS.Timeout | null;
  polling: boolean;
  lastSignature: string | null;
  /** Last successfully persisted payload/detail content signatures per match id. */
  persistedSignatures: Map<string, { payload: string; detail?: string }>;
}

const globalForLive = globalThis as unknown as { __kbLiveRuntime?: LiveRuntime };

function envNumber(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

export function isLiveDisabled(): boolean {
  return (process.env.LIVE_DISABLED ?? '').trim().toLowerCase() === 'true';
}

export function getLivePollMs(): number {
  return envNumber('LIVE_POLL_MS', 2500, 1000, 60_000);
}

function getFreshMs(): number {
  return envNumber('LIVE_CACHE_FRESH_MS', 1800, 250, 60_000);
}

function getStaleMs(freshMs: number): number {
  return Math.max(freshMs, envNumber('LIVE_CACHE_STALE_MS', 6 * 60 * 60 * 1000, freshMs, 24 * 60 * 60 * 1000));
}

function getRuntime(): LiveRuntime {
  if (globalForLive.__kbLiveRuntime) return globalForLive.__kbLiveRuntime;
  const freshMs = getFreshMs();
  const staleMs = getStaleMs(freshMs);
  const listBreaker = new CircuitBreaker(4, 15_000);
  const detailBreaker = new CircuitBreaker(4, 15_000);
  const runtime: LiveRuntime = {
    freshMs,
    staleMs,
    pollMs: getLivePollMs(),
    listBreaker,
    detailBreaker,
    listCache: new SingleFlightCache<LiveMatch[]>({
      freshMs,
      staleMs,
      maxEntries: 8,
      breaker: listBreaker,
    }),
    detailCache: new SingleFlightCache<LiveMatchDetail>({
      freshMs,
      staleMs,
      maxEntries: 64,
      breaker: detailBreaker,
    }),
    lastError: null,
    lastSuccessAt: null,
    lastListFetchedAt: null,
    timer: null,
    polling: false,
    lastSignature: null,
    persistedSignatures: new Map(),
  };
  globalForLive.__kbLiveRuntime = runtime;
  return runtime;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Exposed for tests: drops cached data + metrics but keeps timers untouched. */
export function resetLiveRuntime(): void {
  const runtime = globalForLive.__kbLiveRuntime;
  if (!runtime) return;
  runtime.listCache.clear();
  runtime.detailCache.clear();
  runtime.listCache.resetStats();
  runtime.detailCache.resetStats();
  runtime.listBreaker.reset();
  runtime.detailBreaker.reset();
  runtime.lastError = null;
  runtime.lastSuccessAt = null;
  runtime.lastListFetchedAt = null;
  runtime.lastSignature = null;
  runtime.persistedSignatures.clear();
}

// ── Persistence (durable snapshot + change_seq diff) ──────────────────────────────────────

const persistStats = { lastLogAt: 0 };

function logPersistenceError(err: unknown): void {
  const now = Date.now();
  if (now - persistStats.lastLogAt > 30_000) {
    persistStats.lastLogAt = now;
    console.error('[live] snapshot persist failed:', errorMessage(err));
  }
}

const PERSIST_CONCURRENCY = 4;

/** Stable content signature: ignores fetch-time metadata (`updatedAt`, `fetchedAt`). */
function contentSignature(value: object): string {
  const record = { ...(value as Record<string, unknown>) };
  delete record.updatedAt;
  delete record.fetchedAt;
  return JSON.stringify(record);
}

/**
 * Upserts one match snapshot only when its content actually changed since the last successful
 * write in this process. The in-memory signature is updated only after the query succeeds, so a
 * failed write is retried on the next poll (no permanent skip, no write every tick).
 */
async function persistMatchRow(
  runtime: LiveRuntime,
  match: CbLiveMatch,
  detail: CbMatchDetail | null,
): Promise<boolean> {
  const payloadSig = contentSignature(match);
  const detailSig = detail ? contentSignature(detail) : undefined;
  const previous = runtime.persistedSignatures.get(match.id);
  if (
    previous &&
    previous.payload === payloadSig &&
    (detailSig === undefined || previous.detail === detailSig)
  ) {
    return false;
  }
  try {
    await query(
      `INSERT INTO live_matches (id, source, source_id, state, status, payload, detail, change_seq, last_changed_at, updated_at)
       VALUES ($1, 'cricbuzz', $2, $3, $4, $5::jsonb, $6::jsonb, 1, now(), now())
       ON CONFLICT (id) DO UPDATE SET
         state = EXCLUDED.state,
         status = EXCLUDED.status,
         payload = EXCLUDED.payload,
         detail = COALESCE(EXCLUDED.detail, live_matches.detail),
         updated_at = now(),
         change_seq = CASE
           WHEN live_matches.payload - 'updatedAt' IS DISTINCT FROM (EXCLUDED.payload - 'updatedAt') THEN live_matches.change_seq + 1
           ELSE live_matches.change_seq
         END,
         last_changed_at = CASE
           WHEN live_matches.payload - 'updatedAt' IS DISTINCT FROM (EXCLUDED.payload - 'updatedAt') THEN now()
           ELSE live_matches.last_changed_at
         END`,
      [
        match.id,
        String(match.sourceId),
        match.state,
        match.status,
        JSON.stringify(match),
        detail ? JSON.stringify(detail) : null,
      ],
    );
    runtime.persistedSignatures.set(match.id, {
      payload: payloadSig,
      detail: detailSig ?? runtime.persistedSignatures.get(match.id)?.detail ?? previous?.detail,
    });
    return true;
  } catch (err) {
    logPersistenceError(err);
    return false;
  }
}

/**
 * Persists only changed matches from the list poller, with bounded write concurrency, so a
 * 34-match Cricbuzz list does not stampede Postgres every 2.5 s with identical snapshots.
 */
async function persistList(runtime: LiveRuntime, matches: LiveMatch[]): Promise<void> {
  const changed = matches.filter((match) => {
    const previous = runtime.persistedSignatures.get(match.id);
    return !previous || previous.payload !== contentSignature(match);
  });
  if (changed.length === 0) return;
  let next = 0;
  const workers = Array.from(
    { length: Math.min(PERSIST_CONCURRENCY, changed.length) },
    async () => {
      while (next < changed.length) {
        const index = next;
        next += 1;
        await persistMatchRow(runtime, changed[index], null);
      }
    },
  );
  await Promise.all(workers);
}

// ── Loaders ───────────────────────────────────────────────────────────────────────────────

const STATE_ORDER: Record<LiveMatch['stateGroup'], number> = {
  live: 0,
  break: 1,
  upcoming: 2,
  completed: 3,
};

function sortMatches(matches: LiveMatch[]): LiveMatch[] {
  return [...matches].sort((a, b) => {
    const byGroup = STATE_ORDER[a.stateGroup] - STATE_ORDER[b.stateGroup];
    if (byGroup !== 0) return byGroup;
    const aStart = a.startDate ?? 0;
    const bStart = b.startDate ?? 0;
    return bStart - aStart || a.sourceId - b.sourceId;
  });
}

function signatureOf(matches: LiveMatch[]): string {
  return matches
    .map(
      (m) =>
        `${m.id}:${m.stateGroup}:${m.status}:${m.scores
          .map((s) => `${s.inningsId}:${s.runs}/${s.wickets}@${s.overs}`)
          .join(',')}`,
    )
    .join('|');
}

const REDIS_LIVE_LIST_KEY = 'krikbuzz:live:list:v1';
const REDIS_LIVE_TTL_SEC = 6 * 60 * 60;

interface RedisLiveListPayload {
  fetchedAt: number;
  signature: string;
  matches: LiveMatch[];
}

async function writeListToRedis(payload: RedisLiveListPayload): Promise<void> {
  const redis = getRedis();
  if (!redis || redis.status !== 'ready') return;
  try {
    await redis.set(REDIS_LIVE_LIST_KEY, JSON.stringify(payload), 'EX', REDIS_LIVE_TTL_SEC);
  } catch (err) {
    logPersistenceError(err);
  }
}

async function readListFromRedis(): Promise<RedisLiveListPayload | null> {
  const redis = getRedis();
  if (!redis || redis.status !== 'ready') return null;
  try {
    const raw = await redis.get(REDIS_LIVE_LIST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RedisLiveListPayload>;
    if (!Array.isArray(parsed.matches) || !Number.isFinite(parsed.fetchedAt)) return null;
    return {
      fetchedAt: Number(parsed.fetchedAt),
      signature: typeof parsed.signature === 'string' ? parsed.signature : '',
      matches: parsed.matches,
    };
  } catch {
    return null;
  }
}

async function loadLiveList(runtime: LiveRuntime): Promise<LiveMatch[]> {
  try {
    const fetched = await fetchCricbuzzLive();
    const matches = sortMatches(fetched);
    const fetchedAt = Date.now();
    runtime.lastError = null;
    runtime.lastSuccessAt = fetchedAt;
    runtime.lastListFetchedAt = fetchedAt;
    await persistList(runtime, matches);
    const signature = signatureOf(matches);
    // Share normalised list across cluster workers via Redis L2 cache.
    void writeListToRedis({ fetchedAt, signature, matches });
    if (signature !== runtime.lastSignature) {
      const previous = runtime.lastSignature;
      runtime.lastSignature = signature;
      const counts = { live: 0, break: 0, upcoming: 0, completed: 0 };
      for (const match of matches) counts[match.stateGroup] += 1;
      if (previous !== null) {
        console.log(
          `[live] Cricbuzz update · ${matches.length} matches (live ${counts.live}, break ${counts.break}, upcoming ${counts.upcoming}, completed ${counts.completed})`,
        );
      }
      // Push live updates immediately to SSE listeners across every worker.
      getBus().publish({
        type: 'live_update',
        fetchedAt,
        signature,
        matches,
      });
    }
    return matches;
  } catch (err) {
    runtime.lastError = errorMessage(err);
    throw err;
  }
}

interface SnapshotRow {
  payload: CbLiveMatch;
  detail: CbMatchDetail | null;
  change_seq: string | number;
  updated_at: Date | string;
}

async function readListSnapshot(): Promise<{ matches: LiveMatch[]; fetchedAt: number | null }> {
  try {
    const res = await query<SnapshotRow>(
      `SELECT payload, detail, change_seq, updated_at FROM live_matches WHERE source = 'cricbuzz' ORDER BY updated_at DESC LIMIT 40`,
    );
    const matches = sortMatches(res.rows.map((row) => row.payload).filter(Boolean));
    const latest = res.rows.reduce<number | null>((max, row) => {
      const t = row.updated_at instanceof Date ? row.updated_at.getTime() : Date.parse(String(row.updated_at));
      return Number.isFinite(t) ? Math.max(max ?? 0, t) : max;
    }, null);
    return { matches, fetchedAt: latest };
  } catch (err) {
    logPersistenceError(err);
    return { matches: [], fetchedAt: null };
  }
}

async function readDetailSnapshot(id: string): Promise<CbMatchDetail | null> {
  try {
    const res = await query<{ detail: CbMatchDetail | null }>(
      `SELECT detail FROM live_matches WHERE id = $1`,
      [id],
    );
    return res.rows[0]?.detail ?? null;
  } catch (err) {
    logPersistenceError(err);
    return null;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────────────────

function buildMeta(
  runtime: LiveRuntime,
  cache: CacheOutcome | 'snapshot' | 'empty',
  cacheAgeMs: number,
  fetchedAt: number | null,
  breaker: { state: 'closed' | 'open' | 'half-open'; failures: number; retryInMs: number } | null,
): LiveMeta {
  return {
    source: 'cricbuzz',
    servedAt: Date.now(),
    fetchedAt,
    cache,
    cacheAgeMs: Math.max(0, Math.round(cacheAgeMs)),
    stale: cache === 'stale' || cache === 'snapshot' || cache === 'empty',
    pollIntervalMs: runtime.pollMs,
    stats: runtime.listCache.getStats(),
    breaker,
    lastError: runtime.lastError,
    lastSuccessAt: runtime.lastSuccessAt,
  };
}

function listMeta(runtime: LiveRuntime, outcome: CacheOutcome | 'snapshot' | 'empty', ageMs: number): LiveMeta {
  const fetchedAt = runtime.lastListFetchedAt;
  return buildMeta(runtime, outcome, ageMs, fetchedAt, runtime.listBreaker.snapshot);
}

/**
 * Live matches list. Never throws: returns an empty, stale payload when everything is down.
 *
 * Latency model (stale-while-revalidate):
 *   - memory fresh (< ~1.8 s old)        -> returned immediately (outcome `fresh`)
 *   - memory stale (> fresh window)      -> returned immediately (outcome `stale`) AND one
 *                                           background refresh is kicked off (coalesced)
 *   - nothing cached yet                 -> waits for the in-flight poller fetch (single-flight)
 *   - upstream failing + breaker open    -> last good memory / Postgres snapshot (outcome `snapshot`)
 * The poller calls with `forceRefresh: true` so it always blocks on the upstream fetch.
 */
export async function listLiveMatches(options: { forceRefresh?: boolean } = {}): Promise<LiveMatchesPayload> {
  const runtime = getRuntime();
  if (isLiveDisabled()) {
    const snapshot = await readListSnapshot();
    return {
      matches: snapshot.matches,
      meta: buildMeta(runtime, snapshot.matches.length > 0 ? 'snapshot' : 'empty', 0, snapshot.fetchedAt, null),
    };
  }
  const key = 'live:list';
  const loader = (): Promise<LiveMatch[]> => loadLiveList(runtime);
  const peek = runtime.listCache.peek(key);
  // Non-leader cluster workers read Redis L2 cache first so they don't hit Cricbuzz directly.
  if (!options.forceRefresh && !isFeedPollerWorker() && (!peek || peek.ageMs > runtime.freshMs)) {
    const l2 = await readListFromRedis();
    if (l2) {
      const ageMs = Math.max(0, Date.now() - l2.fetchedAt);
      runtime.listCache.set(key, l2.matches, l2.fetchedAt);
      runtime.lastListFetchedAt = l2.fetchedAt;
      if (ageMs <= runtime.freshMs * 2) {
        return { matches: l2.matches, meta: listMeta(runtime, 'fresh', ageMs) };
      }
      runtime.listCache.markStaleServed();
      return { matches: l2.matches, meta: listMeta(runtime, 'stale', ageMs) };
    }
  }
  if (!options.forceRefresh && peek && peek.ageMs > runtime.freshMs) {
    runtime.listCache.markStaleServed();
    void runtime.listCache.get(key, loader).catch(() => undefined);
    return { matches: peek.value, meta: listMeta(runtime, 'stale', peek.ageMs) };
  }
  try {
    const result = await runtime.listCache.get(key, loader);
    return { matches: result.value, meta: listMeta(runtime, result.outcome, result.ageMs) };
  } catch {
    const snapshot = await readListSnapshot();
    if (snapshot.matches.length > 0) {
      return {
        matches: snapshot.matches,
        meta: buildMeta(runtime, 'snapshot', 0, snapshot.fetchedAt, runtime.listBreaker.snapshot),
      };
    }
    return {
      matches: [],
      meta: buildMeta(runtime, 'empty', 0, null, runtime.listBreaker.snapshot),
    };
  }
}

async function loadLiveDetail(runtime: LiveRuntime, sourceId: number): Promise<LiveMatchDetail> {
  try {
    const detail = await fetchCricbuzzMatch(sourceId);
    runtime.lastError = null;
    runtime.lastSuccessAt = Date.now();
    await persistMatchRow(runtime, detail, detail);
    return detail;
  } catch (err) {
    runtime.lastError = errorMessage(err);
    throw err;
  }
}

export function parseLiveSourceId(idOrSourceId: string): number | null {
  const match = /^(?:cb-)?(\d{1,12})$/.exec(idOrSourceId.trim());
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Detail for one live match (miniscore, commentary, scorecard). Falls back to the last snapshot.
 * Uses the same stale-while-revalidate model as the live list: a cached match page is served
 * instantly while a background refresh updates it (single-flight per match id).
 */
export async function getLiveMatchDetail(
  idOrSourceId: string,
  options: { forceRefresh?: boolean } = {},
): Promise<LiveMatchDetailPayload> {
  const runtime = getRuntime();
  const sourceId = parseLiveSourceId(idOrSourceId);
  if (sourceId === null) {
    throw new ApiError(404, 'LIVE_MATCH_NOT_FOUND', `Live match "${idOrSourceId}" was not found.`);
  }
  const key = `detail:${sourceId}`;
  if (isLiveDisabled()) {
    const snapshot = await readDetailSnapshot(`cb-${sourceId}`);
    if (!snapshot) {
      throw new ApiError(404, 'LIVE_MATCH_NOT_FOUND', `Live match "${idOrSourceId}" is not in the snapshot.`);
    }
    return {
      match: snapshot,
      meta: buildMeta(runtime, 'snapshot', 0, snapshot.fetchedAt ?? null, null),
    };
  }
  const loader = (): Promise<LiveMatchDetail> => loadLiveDetail(runtime, sourceId);
  const peek = runtime.detailCache.peek(key);
  if (!options.forceRefresh && peek && peek.ageMs > runtime.freshMs) {
    runtime.detailCache.markStaleServed();
    void runtime.detailCache.get(key, loader).catch(() => undefined);
    return {
      match: peek.value,
      meta: {
        ...buildMeta(runtime, 'stale', peek.ageMs, peek.value.fetchedAt, runtime.detailBreaker.snapshot),
        stats: runtime.detailCache.getStats(),
      },
    };
  }
  try {
    const result = await runtime.detailCache.get(key, loader);
    return {
      match: result.value,
      meta: {
        ...buildMeta(runtime, result.outcome, result.ageMs, result.value.fetchedAt, runtime.detailBreaker.snapshot),
        stats: runtime.detailCache.getStats(),
      },
    };
  } catch (err) {
    const snapshot = await readDetailSnapshot(`cb-${sourceId}`);
    if (snapshot) {
      return {
        match: snapshot,
        meta: buildMeta(runtime, 'snapshot', 0, snapshot.fetchedAt ?? null, runtime.detailBreaker.snapshot),
      };
    }
    const message = errorMessage(err);
    if (/HTTP 404\b/.test(message)) {
      throw new ApiError(404, 'LIVE_MATCH_NOT_FOUND', `Live match "${idOrSourceId}" was not found.`);
    }
    throw new ApiError(
      502,
      'LIVE_UPSTREAM_UNAVAILABLE',
      'Live scores are temporarily unavailable from the upstream feed. Please try again in a moment.',
    );
  }
}

/** Safe variant for server components: never throws, returns null when no data is available. */
export async function getLiveMatchesForPage(): Promise<LiveMatchesPayload | null> {
  try {
    return await listLiveMatches();
  } catch {
    return null;
  }
}

export async function getLiveMatchDetailForPage(idOrSourceId: string): Promise<LiveMatchDetailPayload | null> {
  try {
    return await getLiveMatchDetail(idOrSourceId);
  } catch {
    return null;
  }
}

/** Operator metrics for `/api/metrics` (pure in-memory reads, never calls upstream). */
export function getLiveMetrics(): {
  disabled: boolean;
  pollIntervalMs: number;
  freshMs: number;
  staleMs: number;
  pollerRunning: boolean;
  list: { stats: CacheStats; breaker: { state: 'closed' | 'open' | 'half-open'; failures: number; retryInMs: number }; lastSuccessAt: number | null; lastFetchedAt: number | null; lastError: string | null };
  detail: { stats: CacheStats; breaker: { state: 'closed' | 'open' | 'half-open'; failures: number; retryInMs: number } };
} {
  const runtime = getRuntime();
  return {
    disabled: isLiveDisabled(),
    pollIntervalMs: runtime.pollMs,
    freshMs: runtime.freshMs,
    staleMs: runtime.staleMs,
    pollerRunning: runtime.timer !== null,
    list: {
      stats: runtime.listCache.getStats(),
      breaker: runtime.listBreaker.snapshot,
      lastSuccessAt: runtime.lastSuccessAt,
      lastFetchedAt: runtime.lastListFetchedAt,
      lastError: runtime.lastError,
    },
    detail: {
      stats: runtime.detailCache.getStats(),
      breaker: runtime.detailBreaker.snapshot,
    },
  };
}

export interface LiveRuntimeHandle {
  stop: () => void;
}

/**
 * Starts the always-on poller that keeps the Cricbuzz live list hot in this process.
 * Call from the custom server only (worker 0). Safe to call twice: returns the existing handle.
 */
export function startLivePoller(): LiveRuntimeHandle | null {
  if (isLiveDisabled()) return null;
  const runtime = getRuntime();
  if (runtime.timer) {
    return {
      stop: () => {
        if (runtime.timer) clearInterval(runtime.timer);
        runtime.timer = null;
      },
    };
  }
  const tick = async (): Promise<void> => {
    if (runtime.polling) return;
    runtime.polling = true;
    try {
      await listLiveMatches({ forceRefresh: true });
    } catch {
      // listLiveMatches never throws; guard against unexpected bugs so the loop keeps going.
    } finally {
      runtime.polling = false;
    }
  };
  void tick();
  runtime.timer = setInterval(() => void tick(), runtime.pollMs);
  runtime.timer.unref?.();
  console.log(`[live] Cricbuzz poller started · every ${runtime.pollMs} ms · cache fresh ${runtime.freshMs} ms`);
  return {
    stop: () => {
      if (runtime.timer) clearInterval(runtime.timer);
      runtime.timer = null;
      runtime.polling = false;
      console.log('[live] Cricbuzz poller stopped');
    },
  };
}
