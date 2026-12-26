// Real cricket news desk: scrape Cricbuzz + ESPNcricinfo headlines, store them immediately with a
// deterministic fallback summary/category, then pass new stories through the configured LLM
// (Plan2API) to rewrite the summary and categorise them. Rows are always served from Postgres so
// the news API is fast and never blocks on an upstream scrape or the AI gateway.
//
// Two background loops (owned by the custom server, leader-safe):
//   * ingest every NEWS_POLL_MS (default 10 min) — Cricbuzz news pages + ESPNcricinfo RSS
//   * AI analysis — up to NEWS_AI_PER_CYCLE pending stories per pass (default 6), sharing the
//     provider's concurrency limiter; when a backlog remains, a short follow-up pass picks it up.

import { query } from '../db';
import { ApiError } from '../http';
import { getLlmProvider } from '../llm/provider';
import {
  NEWS_CATEGORIES,
  fallbackNewsAnalysis,
  type NewsAnalysisInput,
  type NewsAnalysisOutput,
  type NewsCategory,
} from '../llm/news';
import {
  fetchCricbuzzNews,
  fetchEspnNews,
  type ScrapedNewsItem,
} from '../providers/cricbuzz';

export { NEWS_CATEGORIES, type NewsCategory } from '../llm/news';

export type NewsAiStatus = 'pending' | 'ai' | 'fallback';

export interface NewsArticle {
  id: string;
  source: string;
  sourceLabel: string;
  title: string;
  url: string;
  imageUrl: string | null;
  excerpt: string;
  context: string | null;
  storyType: string | null;
  summary: string;
  category: NewsCategory;
  tags: string[];
  publishedAt: string | null;
  publishedLabel: string | null;
  aiStatus: NewsAiStatus;
  aiModel: string | null;
  fetchedAt: string;
  analyzedAt: string | null;
}

export interface NewsCategoryCount {
  name: NewsCategory;
  count: number;
}

export interface NewsMeta {
  source: 'cricbuzz' | 'espncricinfo' | 'mixed' | null;
  total: number;
  pending: number;
  aiCount: number;
  fallbackCount: number;
  pollIntervalMs: number;
  aiPerCycle: number;
  lastIngestAt: number | null;
  lastSuccessAt: number | null;
  lastAiAt: number | null;
  lastError: string | null;
  disabled: boolean;
}

export interface NewsListPayload {
  articles: NewsArticle[];
  total: number;
  category: NewsCategory | null;
  meta: NewsMeta;
}

export interface NewsCategoriesPayload {
  categories: NewsCategoryCount[];
  total: number;
  meta: NewsMeta;
}

interface NewsRuntime {
  timer: NodeJS.Timeout | null;
  followUp: NodeJS.Timeout | null;
  inflightRefresh: Promise<void> | null;
  inflightAnalyze: Promise<number> | null;
  lastIngestAt: number | null;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastAiAt: number | null;
  lastError: string | null;
  lastSourceCounts: { cricbuzz: number; espncricinfo: number };
  lastLogAt: number;
}

const globalForNews = globalThis as unknown as { __kbNewsRuntime?: NewsRuntime };

function envNumber(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

export function isNewsDisabled(): boolean {
  return (process.env.NEWS_DISABLED ?? '').trim().toLowerCase() === 'true';
}

export function getNewsPollMs(): number {
  return envNumber('NEWS_POLL_MS', 10 * 60 * 1000, 30_000, 6 * 60 * 60 * 1000);
}

function getAiPerCycle(): number {
  return envNumber('NEWS_AI_PER_CYCLE', 6, 0, 20);
}

function getRuntime(): NewsRuntime {
  if (globalForNews.__kbNewsRuntime) return globalForNews.__kbNewsRuntime;
  const runtime: NewsRuntime = {
    timer: null,
    followUp: null,
    inflightRefresh: null,
    inflightAnalyze: null,
    lastIngestAt: null,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastAiAt: null,
    lastError: null,
    lastSourceCounts: { cricbuzz: 0, espncricinfo: 0 },
    lastLogAt: 0,
  };
  globalForNews.__kbNewsRuntime = runtime;
  return runtime;
}

function logError(runtime: NewsRuntime, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  runtime.lastError = message;
  const now = Date.now();
  if (now - runtime.lastLogAt > 10_000) {
    runtime.lastLogAt = now;
    console.error('[news]', message);
  }
}

/** Exposed for tests: forget in-memory metrics (DB rows are untouched). */
export function resetNewsRuntime(): void {
  const runtime = globalForNews.__kbNewsRuntime;
  if (!runtime) return;
  runtime.lastIngestAt = null;
  runtime.lastAttemptAt = null;
  runtime.lastSuccessAt = null;
  runtime.lastAiAt = null;
  runtime.lastError = null;
  runtime.lastSourceCounts = { cricbuzz: 0, espncricinfo: 0 };
}

// ── Row helpers ───────────────────────────────────────────────────────────────────────────

interface NewsRow {
  id: string;
  source: string;
  source_label: string;
  title: string;
  url: string;
  image_url: string | null;
  excerpt: string | null;
  context: string | null;
  story_type: string | null;
  summary: string | null;
  category: string;
  tags: string[] | null;
  published_at: Date | string | null;
  published_label: string | null;
  ai_status: string;
  ai_model: string | null;
  fetched_at: Date | string;
  analyzed_at: Date | string | null;
}

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function isCategory(value: string): value is NewsCategory {
  return (NEWS_CATEGORIES as readonly string[]).includes(value);
}

function toArticle(row: NewsRow): NewsArticle {
  return {
    id: row.id,
    source: row.source,
    sourceLabel: row.source_label,
    title: row.title,
    url: row.url,
    imageUrl: row.image_url,
    excerpt: row.excerpt ?? '',
    context: row.context,
    storyType: row.story_type,
    summary: row.summary ?? row.excerpt ?? '',
    category: isCategory(row.category) ? row.category : 'Other',
    tags: Array.isArray(row.tags) ? row.tags : [],
    publishedAt: iso(row.published_at),
    publishedLabel: row.published_label,
    aiStatus: row.ai_status === 'ai' || row.ai_status === 'pending' ? row.ai_status : 'fallback',
    aiModel: row.ai_model,
    fetchedAt: iso(row.fetched_at) ?? new Date().toISOString(),
    analyzedAt: iso(row.analyzed_at),
  };
}

function analysisInputOf(row: {
  title: string;
  excerpt: string | null;
  context: string | null;
  story_type?: string | null;
  storyType?: string | null;
  source_label?: string;
  sourceLabel?: string;
  source?: string;
}): NewsAnalysisInput {
  return {
    title: row.title,
    excerpt: row.excerpt ?? '',
    context: row.context ?? undefined,
    storyType: row.storyType ?? row.story_type ?? undefined,
    source: row.sourceLabel ?? row.source ?? undefined,
  };
}

// ── Ingestion ─────────────────────────────────────────────────────────────────────────────

function fallbackFor(item: ScrapedNewsItem): NewsAnalysisOutput {
  return fallbackNewsAnalysis({
    title: item.title,
    excerpt: item.excerpt,
    context: item.context ?? undefined,
    storyType: item.storyType ?? undefined,
    source: item.sourceLabel,
  });
}

async function upsertItem(item: ScrapedNewsItem): Promise<boolean> {
  const fallback = fallbackFor(item);
  const res = await query<{ inserted: boolean }>(
    `INSERT INTO news_articles
       (id, source, source_label, title, url, image_url, excerpt, context, story_type,
        summary, category, tags, published_at, published_label, ai_status, fetched_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, 'pending', now())
     ON CONFLICT (url) DO UPDATE SET
       title = EXCLUDED.title,
       excerpt = COALESCE(NULLIF(EXCLUDED.excerpt, ''), news_articles.excerpt),
       image_url = COALESCE(EXCLUDED.image_url, news_articles.image_url),
       context = COALESCE(EXCLUDED.context, news_articles.context),
       story_type = COALESCE(EXCLUDED.story_type, news_articles.story_type),
       published_label = COALESCE(EXCLUDED.published_label, news_articles.published_label),
       published_at = COALESCE(news_articles.published_at, EXCLUDED.published_at),
       fetched_at = now()
     RETURNING (xmax = 0) AS inserted`,
    [
      item.id,
      item.source,
      item.sourceLabel,
      item.title,
      item.url,
      item.imageUrl,
      item.excerpt,
      item.context,
      item.storyType,
      fallback.summary,
      fallback.category,
      JSON.stringify(fallback.tags),
      item.publishedAt,
      item.publishedLabel,
    ],
  );
  return Boolean(res.rows[0]?.inserted);
}

async function ingestNews(runtime: NewsRuntime): Promise<{ inserted: number; seen: number }> {
  const [cbResult, espnResult] = await Promise.allSettled([fetchCricbuzzNews(), fetchEspnNews()]);
  const items: ScrapedNewsItem[] = [];
  const seenIds = new Set<string>();
  const pushAll = (list: ScrapedNewsItem[]): void => {
    for (const item of list) {
      if (seenIds.has(item.url)) continue;
      seenIds.add(item.url);
      items.push(item);
    }
  };
  const failures: string[] = [];
  let cbCount = 0;
  let espnCount = 0;
  if (cbResult.status === 'fulfilled') {
    pushAll(cbResult.value);
    cbCount = cbResult.value.length;
  } else {
    failures.push(cbResult.reason instanceof Error ? cbResult.reason.message : String(cbResult.reason));
  }
  if (espnResult.status === 'fulfilled') {
    pushAll(espnResult.value);
    espnCount = espnResult.value.length;
  } else {
    failures.push(espnResult.reason instanceof Error ? espnResult.reason.message : String(espnResult.reason));
  }

  runtime.lastIngestAt = Date.now();
  runtime.lastSourceCounts = { cricbuzz: cbCount, espncricinfo: espnCount };
  if (cbResult.status === 'fulfilled' || espnResult.status === 'fulfilled') {
    runtime.lastSuccessAt = runtime.lastIngestAt;
    runtime.lastError = failures.length > 0 ? failures.join('; ') : null;
  } else if (failures.length > 0) {
    runtime.lastError = failures.join('; ');
  }

  let inserted = 0;
  for (const item of items) {
    try {
      if (await upsertItem(item)) inserted += 1;
    } catch (err) {
      // A single bad row must not abort the whole batch.
      console.error('[news] upsert failed:', err instanceof Error ? err.message : String(err));
    }
  }
  if (items.length === 0) {
    const message = failures.join('; ') || 'No news items returned by upstream sources';
    throw new Error(message);
  }
  if (inserted > 0 || cbCount + espnCount > 0) {
    console.log(
      `[news] ingested ${inserted} new / ${items.length} seen (cricbuzz ${cbCount}, espncricinfo ${espnCount})`,
    );
  }
  return { inserted, seen: items.length };
}

// ── AI analysis ───────────────────────────────────────────────────────────────────────────

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    timer.unref?.();
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

async function saveAnalysis(
  id: string,
  analysis: NewsAnalysisOutput,
  status: NewsAiStatus,
  model: string | null,
): Promise<void> {
  await query(
    `UPDATE news_articles
     SET summary = $2, category = $3, tags = $4::jsonb, ai_status = $5, ai_model = $6, analyzed_at = now()
     WHERE id = $1`,
    [id, analysis.summary, analysis.category, JSON.stringify(analysis.tags), status, model],
  );
}

async function analyzeOne(row: NewsRow, model: string | null): Promise<NewsAiStatus> {
  const input = analysisInputOf(row);
  const provider = getLlmProvider();
  if (provider.kind === 'mock') {
    const fallback = fallbackNewsAnalysis(input);
    await saveAnalysis(row.id, fallback, 'fallback', 'fallback');
    return 'fallback';
  }
  const result = await withTimeout(provider.analyzeNews(input), 12_000);
  if (result) {
    await saveAnalysis(row.id, result, 'ai', model);
    return 'ai';
  }
  // Keep the deterministic fallback already stored at insert time, but refresh it so a row that
  // was inserted before a taxonomy tweak still lands in the right bucket.
  const fallback = fallbackNewsAnalysis(input);
  await saveAnalysis(row.id, fallback, 'fallback', model);
  return 'fallback';
}

/**
 * Runs AI analysis for up to `limit` pending articles. Never throws. Returns how many articles
 * were processed. Exported for tests and for the poller's follow-up pass.
 */
export async function analyzePendingNews(limit: number): Promise<number> {
  const runtime = getRuntime();
  if (isNewsDisabled() || limit <= 0) return 0;
  if (runtime.inflightAnalyze) return runtime.inflightAnalyze;

  const run = (async (): Promise<number> => {
    let rows: NewsRow[];
    try {
      const res = await query<NewsRow>(
        `SELECT * FROM news_articles
         WHERE ai_status = 'pending'
         ORDER BY published_at DESC NULLS LAST, fetched_at DESC
         LIMIT $1`,
        [Math.min(limit, 20)],
      );
      rows = res.rows;
    } catch (err) {
      logError(runtime, err);
      return 0;
    }
    if (rows.length === 0) return 0;

    const provider = getLlmProvider();
    const model =
      provider.kind === 'plan2api'
        ? (process.env.PLAN2API_MODEL ?? 'plan2api').trim() || 'plan2api'
        : 'fallback';

    let processed = 0;
    let aiCount = 0;
    const concurrency = Math.min(2, rows.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < rows.length) {
        const row = rows[next];
        next += 1;
        try {
          const status = await analyzeOne(row, model);
          processed += 1;
          if (status === 'ai') aiCount += 1;
        } catch (err) {
          logError(runtime, err);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (processed > 0) {
      runtime.lastAiAt = Date.now();
      console.log(`[news] AI analysed ${processed} article(s) (${aiCount} model, ${processed - aiCount} fallback)`);
    }
    return processed;
  })();

  runtime.inflightAnalyze = run;
  try {
    return await run;
  } finally {
    runtime.inflightAnalyze = null;
  }
}

/**
 * One refresh pass: scrape fresh headlines and analyse up to `analyzeLimit` pending stories.
 * Concurrent callers share the in-flight pass. Never throws; returns ingest counts.
 */
export async function refreshNews(options: { analyzeLimit?: number } = {}): Promise<{ inserted: number; seen: number } | null> {
  const runtime = getRuntime();
  if (isNewsDisabled()) return null;
  if (runtime.inflightRefresh) {
    await runtime.inflightRefresh.catch(() => undefined);
    return null;
  }
  const limit = options.analyzeLimit ?? getAiPerCycle();
  const pass = (async (): Promise<void> => {
    runtime.lastAttemptAt = Date.now();
    try {
      await ingestNews(runtime);
    } catch (err) {
      logError(runtime, err);
    }
    try {
      await analyzePendingNews(limit);
    } catch (err) {
      logError(runtime, err);
    }
  })();
  runtime.inflightRefresh = pass;
  try {
    await pass;
  } finally {
    runtime.inflightRefresh = null;
  }
  return null;
}

async function ensureNewsAttempted(): Promise<void> {
  const runtime = getRuntime();
  if (isNewsDisabled()) return;
  if (runtime.inflightRefresh) {
    await withTimeout(runtime.inflightRefresh, 9000);
    return;
  }
  if (runtime.lastAttemptAt && Date.now() - runtime.lastAttemptAt < 15_000) return;
  await withTimeout(refreshNews(), 9000);
}

// ── Read API ──────────────────────────────────────────────────────────────────────────────

export function isNewsCategory(value: string): value is NewsCategory {
  return isCategory(value);
}

interface NewsCounts {
  total: number;
  pending: number;
  aiCount: number;
  fallbackCount: number;
}

async function readCounts(): Promise<NewsCounts> {
  try {
    const res = await query<{ total: string; pending: string; ai: string; fallback: string }>(
      `SELECT count(*)::text AS total,
              count(*) FILTER (WHERE ai_status = 'pending')::text AS pending,
              count(*) FILTER (WHERE ai_status = 'ai')::text AS ai,
              count(*) FILTER (WHERE ai_status NOT IN ('pending', 'ai'))::text AS fallback
       FROM news_articles`,
    );
    const row = res.rows[0];
    return {
      total: Number(row?.total ?? 0),
      pending: Number(row?.pending ?? 0),
      aiCount: Number(row?.ai ?? 0),
      fallbackCount: Number(row?.fallback ?? 0),
    };
  } catch {
    return { total: 0, pending: 0, aiCount: 0, fallbackCount: 0 };
  }
}

function buildMeta(runtime: NewsRuntime, counts: NewsCounts): NewsMeta {
  const { cricbuzz, espncricinfo } = runtime.lastSourceCounts;
  const source: NewsMeta['source'] =
    cricbuzz > 0 && espncricinfo > 0 ? 'mixed' : cricbuzz > 0 ? 'cricbuzz' : espncricinfo > 0 ? 'espncricinfo' : null;
  return {
    source,
    total: counts.total,
    pending: counts.pending,
    aiCount: counts.aiCount,
    fallbackCount: counts.fallbackCount,
    pollIntervalMs: getNewsPollMs(),
    aiPerCycle: getAiPerCycle(),
    lastIngestAt: runtime.lastIngestAt,
    lastSuccessAt: runtime.lastSuccessAt,
    lastAiAt: runtime.lastAiAt,
    lastError: runtime.lastError,
    disabled: isNewsDisabled(),
  };
}

export interface ListNewsOptions {
  category?: string | null;
  limit?: number;
  source?: string | null;
}

/** Lists news newest-first. Unknown categories are rejected with a 400. */
export async function listNews(options: ListNewsOptions = {}): Promise<NewsListPayload> {
  const runtime = getRuntime();
  let category: NewsCategory | null = null;
  if (options.category && options.category.trim() !== '' && options.category.toLowerCase() !== 'all') {
    const candidate = options.category.trim();
    const match = NEWS_CATEGORIES.find((name) => name.toLowerCase() === candidate.toLowerCase());
    if (!match) {
      throw new ApiError(400, 'INVALID_CATEGORY', `Unknown news category "${candidate}".`);
    }
    category = match;
  }
  const limitRaw = Number(options.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.round(limitRaw), 60) : 24;
  const source = (options.source ?? '').trim().toLowerCase() || null;

  const runQuery = async (): Promise<{ rows: NewsRow[]; total: number }> => {
    const params: unknown[] = [];
    const where: string[] = [];
    if (category) {
      params.push(category);
      where.push(`category = $${params.length}`);
    }
    if (source) {
      params.push(source);
      where.push(`source = $${params.length}`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rowsRes = await query<NewsRow>(
      `SELECT * FROM news_articles ${whereSql}
       ORDER BY published_at DESC NULLS LAST, fetched_at DESC
       LIMIT $${params.length + 1}`,
      [...params, limit],
    );
    const totalRes = await query<{ count: string }>(
      `SELECT count(*)::text AS count FROM news_articles ${whereSql}`,
      params,
    );
    return { rows: rowsRes.rows, total: Number(totalRes.rows[0]?.count ?? 0) };
  };

  try {
    let result = await runQuery();
    if (result.rows.length === 0 && !category && !source) {
      await ensureNewsAttempted();
      result = await runQuery();
    }
    const counts = await readCounts();
    return {
      articles: result.rows.map(toArticle),
      total: result.total,
      category,
      meta: buildMeta(runtime, counts),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    logError(runtime, err);
    return {
      articles: [],
      total: 0,
      category,
      meta: buildMeta(runtime, { total: 0, pending: 0, aiCount: 0, fallbackCount: 0 }),
    };
  }
}

/** Counts per category for the tab bar, in canonical category order. */
export async function listNewsCategories(): Promise<NewsCategoriesPayload> {
  const runtime = getRuntime();
  let rows: Array<{ category: string; count: string }> = [];
  try {
    const res = await query<{ category: string; count: string }>(
      `SELECT category, count(*)::text AS count FROM news_articles GROUP BY category`,
    );
    rows = res.rows;
  } catch (err) {
    logError(runtime, err);
  }
  const byName = new Map<string, number>();
  for (const row of rows) byName.set(row.category, Number(row.count));
  const categories: NewsCategoryCount[] = NEWS_CATEGORIES.map((name) => ({
    name,
    count: byName.get(name) ?? 0,
  }));
  // Preserve any unexpected categories written by a future model response.
  for (const [name, count] of byName) {
    if (!isCategory(name) && count > 0) {
      categories.push({ name: name as NewsCategory, count });
    }
  }
  const counts = await readCounts();
  return {
    categories,
    total: counts.total,
    meta: buildMeta(runtime, counts),
  };
}

/** Operator metrics for `/api/metrics` (in-memory state + one cheap aggregate query). */
export async function getNewsMetrics(): Promise<{
  disabled: boolean;
  pollerRunning: boolean;
  pollIntervalMs: number;
  aiPerCycle: number;
  counts: NewsCounts;
  sources: { cricbuzz: number; espncricinfo: number };
  lastIngestAt: number | null;
  lastSuccessAt: number | null;
  lastAiAt: number | null;
  lastError: string | null;
}> {
  const runtime = getRuntime();
  const counts = await readCounts();
  return {
    disabled: isNewsDisabled(),
    pollerRunning: runtime.timer !== null,
    pollIntervalMs: getNewsPollMs(),
    aiPerCycle: getAiPerCycle(),
    counts,
    sources: { ...runtime.lastSourceCounts },
    lastIngestAt: runtime.lastIngestAt,
    lastSuccessAt: runtime.lastSuccessAt,
    lastAiAt: runtime.lastAiAt,
    lastError: runtime.lastError,
  };
}

// ── Background loop ───────────────────────────────────────────────────────────────────────

export interface NewsPollerHandle {
  stop: () => void;
}

/**
 * Starts the news ingestion + AI analysis loop. Safe to call twice; the second call returns a
 * handle to the same loop. Each worker runs its own loop, sharing one AI concurrency limiter.
 */
export function startNewsPoller(): NewsPollerHandle | null {
  if (isNewsDisabled()) return null;
  const runtime = getRuntime();
  const start = async (): Promise<void> => {
    try {
      await refreshNews();
    } catch (err) {
      logError(runtime, err);
    }
    // If more stories are still waiting for AI, pick them up shortly instead of waiting a full poll.
    const counts = await readCounts();
    if (counts.pending > 0 && !runtime.followUp) {
      runtime.followUp = setTimeout(() => {
        runtime.followUp = null;
        void analyzePendingNews(getAiPerCycle()).then(async (processed) => {
          if (processed > 0) {
            const after = await readCounts();
            if (after.pending > 0 && runtime.timer) {
              runtime.followUp = setTimeout(() => {
                runtime.followUp = null;
                void analyzePendingNews(getAiPerCycle());
              }, 6000);
              runtime.followUp.unref?.();
            }
          }
        }).catch(() => undefined);
      }, 6000);
      runtime.followUp.unref?.();
    }
  };
  if (!runtime.timer) {
    runtime.timer = setInterval(() => void start(), getNewsPollMs());
    runtime.timer.unref?.();
    console.log(
      `[news] poller started · every ${Math.round(getNewsPollMs() / 1000)} s · AI up to ${getAiPerCycle()} per cycle`,
    );
  }
  void start();
  return {
    stop: () => {
      if (runtime.timer) clearInterval(runtime.timer);
      if (runtime.followUp) clearTimeout(runtime.followUp);
      runtime.timer = null;
      runtime.followUp = null;
      console.log('[news] poller stopped');
    },
  };
}
