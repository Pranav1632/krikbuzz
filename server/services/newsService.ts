// Real cricket news desk: scrape Cricbuzz + ESPNcricinfo headlines, store them immediately with a
// deterministic fallback summary/category, then pass new stories through the configured LLM
// (Plan2API) to rewrite the summary and categorise them. Rows are always served from Postgres so
// the news API is fast and never blocks on an upstream scrape or the AI gateway.
//
// Two background loops (owned by the custom server, leader-safe):
//   * ingest every NEWS_POLL_MS (default 10 min) — Cricbuzz news pages + ESPNcricinfo RSS
//   * AI analysis — up to NEWS_AI_PER_CYCLE pending stories per pass (default 6), sharing the
//     provider's concurrency limiter; when a backlog remains, a short follow-up pass picks it up.

import type { PoolClient } from 'pg';
import { query, withTransaction } from '../db';
import { ApiError } from '../http';
import { getMandatoryLlmProvider } from '../llm/provider';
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

type RefreshResult = { inserted: number; seen: number };

interface NewsRuntime {
  timer: NodeJS.Timeout | null;
  followUp: NodeJS.Timeout | null;
  inflightRefresh: Promise<RefreshResult | null> | null;
  inflightAnalyze: Promise<number> | null;
  lastIngestAt: number | null;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastAiAt: number | null;
  lastError: string | null;
  lastSourceCounts: { cricbuzz: number; espncricinfo: number };
  lastLogAt: number;
  /** One-shot re-queue of deterministic-fallback rows once a live AI provider is active. */
  fallbackRequeued: boolean;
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
    fallbackRequeued: false,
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
  runtime.fallbackRequeued = false;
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

// Common words ignored when comparing headlines across sources.
const TITLE_STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with',
  'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'after', 'before', 'over', 'under',
  'into', 'out', 'up', 'down', 'off', 'vs', 'v', 'its', 'it', 'this', 'that', 'their', 'his',
  'her', 'he', 'she', 'they', 'we', 'you', 'i', 'has', 'have', 'had', 'will', 'would', 'can',
  'could', 'may', 'might', 'not', 'but', 'than', 'then', 'when', 'while', 'about', 'amid',
]);

/** Normalised, stop-word-free title tokens used for cross-source story dedupe. */
export function titleTokens(title: string): string[] {
  const normalized = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!normalized) return [];
  return normalized.split(/\s+/).filter((token) => token.length > 0 && !TITLE_STOP_WORDS.has(token));
}

/**
 * True when two headlines describe the same story: identical normalised token sets, or a
 * near-identical Jaccard overlap (>= 0.75 with at least 4 shared tokens, e.g. the same wire
 * story with a slightly different tail). Deliberately conservative to avoid merging distinct
 * matches/topics.
 */
export function isDuplicateTitle(a: string, b: string): boolean {
  const aTokens = new Set(titleTokens(a));
  const bTokens = new Set(titleTokens(b));
  if (aTokens.size === 0 || bTokens.size === 0) return false;
  const aKey = [...aTokens].sort().join(' ');
  const bKey = [...bTokens].sort().join(' ');
  if (aKey === bKey) return true;
  let shared = 0;
  for (const token of aTokens) if (bTokens.has(token)) shared += 1;
  const union = aTokens.size + bTokens.size - shared;
  return shared >= 4 && union > 0 && shared / union >= 0.75;
}

async function ingestNews(runtime: NewsRuntime): Promise<RefreshResult> {
  const [cbResult, espnResult] = await Promise.allSettled([fetchCricbuzzNews(), fetchEspnNews()]);
  const rawItems: ScrapedNewsItem[] = [];
  const seenIds = new Set<string>();
  const pushAll = (list: ScrapedNewsItem[]): void => {
    for (const item of list) {
      if (seenIds.has(item.url)) continue;
      seenIds.add(item.url);
      rawItems.push(item);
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

  if (rawItems.length === 0) {
    const message = failures.join('; ') || 'No news items returned by upstream sources';
    throw new Error(message);
  }

  // Cross-source dedupe: Cricbuzz and ESPNcricinfo often cover the same story with a
  // different URL and near-identical headline. Keep the first source's item (Cricbuzz is
  // pushed first) and also skip items duplicating a recent story from the other source.
  let existing: Array<{ source: string; title: string }> = [];
  try {
    const res = await query<{ source: string; title: string }>(
      `SELECT source, title FROM news_articles ORDER BY fetched_at DESC LIMIT 400`,
    );
    existing = res.rows;
  } catch (err) {
    console.error('[news] could not load existing titles for dedupe:', err instanceof Error ? err.message : String(err));
  }
  const uniqueItems: ScrapedNewsItem[] = [];
  const accepted: Array<{ source: string; title: string }> = [];
  let duplicateCount = 0;
  for (const item of rawItems) {
    const duplicate = accepted.some(
      (other) => other.source !== item.source && isDuplicateTitle(item.title, other.title),
    ) || existing.some(
      (other) => other.source !== item.source && isDuplicateTitle(item.title, other.title),
    );
    if (duplicate) {
      duplicateCount += 1;
      continue;
    }
    accepted.push({ source: item.source, title: item.title });
    uniqueItems.push(item);
  }

  let inserted = 0;
  for (const item of uniqueItems) {
    try {
      if (await upsertItem(item)) inserted += 1;
    } catch (err) {
      // A single bad row must not abort the whole batch.
      console.error('[news] upsert failed:', err instanceof Error ? err.message : String(err));
    }
  }
  if (inserted > 0 || uniqueItems.length > 0) {
    console.log(
      `[news] ingested ${inserted} new / ${uniqueItems.length} seen (cricbuzz ${cbCount}, espncricinfo ${espnCount}${duplicateCount > 0 ? `, ${duplicateCount} cross-source duplicate(s) skipped` : ''})`,
    );
  }
  return { inserted, seen: uniqueItems.length };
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
  const provider = getMandatoryLlmProvider();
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
 * Atomically claims up to `limit` pending articles (or stale `processing` rows older than
 * 2 minutes after a crash) using `FOR UPDATE SKIP LOCKED`, so concurrent workers never send
 * the same article to the LLM twice.
 */
async function claimPendingNewsTx(client: PoolClient, limit: number): Promise<NewsRow[]> {
  const claimed = await client.query<NewsRow>(
    `WITH picked AS (
       SELECT id FROM news_articles
       WHERE ai_status = 'pending'
          OR (ai_status = 'processing' AND COALESCE(analyzed_at, fetched_at) < now() - interval '2 minutes')
       ORDER BY published_at DESC NULLS LAST, fetched_at DESC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE news_articles AS n
     SET ai_status = 'processing', analyzed_at = now()
     FROM picked
     WHERE n.id = picked.id
     RETURNING n.*`,
    [Math.min(limit, 20)],
  );
  return claimed.rows;
}

/**
 * Re-queues deterministic-fallback articles once a live AI provider is enabled (opt-in via
 * NEWS_RETRY_FALLBACK=true). Runs once per process boot.
 */
export async function requeueFallbackNews(): Promise<number> {
  const provider = getMandatoryLlmProvider();
  if (provider.kind === 'mock') return 0;
  const res = await query(
    `UPDATE news_articles
     SET ai_status = 'pending', analyzed_at = NULL
     WHERE ai_status = 'fallback'`,
  );
  return res.rowCount ?? 0;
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
      rows = await withTransaction((client) => claimPendingNewsTx(client, limit));
    } catch (err) {
      logError(runtime, err);
      return 0;
    }
    if (rows.length === 0) return 0;

    const provider = getMandatoryLlmProvider();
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
          // Release back to pending so a transient DB/runtime error does not strand the row.
          await query(
            `UPDATE news_articles SET ai_status = 'pending', analyzed_at = NULL WHERE id = $1 AND ai_status = 'processing'`,
            [row.id],
          ).catch(() => undefined);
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
export async function refreshNews(options: { analyzeLimit?: number } = {}): Promise<RefreshResult | null> {
  const runtime = getRuntime();
  if (isNewsDisabled()) return null;
  if (runtime.inflightRefresh) {
    return await runtime.inflightRefresh.catch(() => null);
  }
  const limit = options.analyzeLimit ?? getAiPerCycle();
  const pass = (async (): Promise<RefreshResult | null> => {
    runtime.lastAttemptAt = Date.now();
    let result: RefreshResult | null = null;
    if (
      !runtime.fallbackRequeued &&
      (process.env.NEWS_RETRY_FALLBACK ?? '').trim().toLowerCase() === 'true' &&
      getMandatoryLlmProvider().kind !== 'mock'
    ) {
      runtime.fallbackRequeued = true;
      try {
        const count = await requeueFallbackNews();
        if (count > 0) console.log(`[news] re-queued ${count} fallback article(s) for AI analysis`);
      } catch (err) {
        logError(runtime, err);
      }
    }
    try {
      result = await ingestNews(runtime);
    } catch (err) {
      logError(runtime, err);
    }
    try {
      await analyzePendingNews(limit);
    } catch (err) {
      logError(runtime, err);
    }
    return result;
  })();
  runtime.inflightRefresh = pass;
  try {
    return await pass;
  } finally {
    runtime.inflightRefresh = null;
  }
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
              count(*) FILTER (WHERE ai_status IN ('pending', 'processing'))::text AS pending,
              count(*) FILTER (WHERE ai_status = 'ai')::text AS ai,
              count(*) FILTER (WHERE ai_status NOT IN ('pending', 'processing', 'ai'))::text AS fallback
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

export interface NewsDigest {
  summary: string;
  highlights: string[];
  category: NewsCategory | null;
  storyCount: number;
  aiCount: number;
  source: 'ai' | 'fallback';
  generatedAt: string;
  cached: boolean;
}

const globalForDigest = globalThis as unknown as {
  __kbNewsDigestCache?: Map<string, { key: string; expiresAt: number; payload: Omit<NewsDigest, 'cached'> }>;
};

function getDigestCache() {
  if (!globalForDigest.__kbNewsDigestCache) {
    globalForDigest.__kbNewsDigestCache = new Map();
  }
  return globalForDigest.__kbNewsDigestCache;
}

function buildFallbackDigest(category: NewsCategory | null, articles: NewsArticle[]): { summary: string; highlights: string[] } {
  if (articles.length === 0) {
    return {
      summary: 'No cricket headlines are on the desk yet. Fresh updates are fetched from Cricbuzz and ESPNcricinfo automatically.',
      highlights: [
        'Sources monitored: Cricbuzz and ESPNcricinfo',
        'Automatic refresh runs in the background every 10 minutes',
        'AI summaries run automatically when PLAN2API_KEY is set',
      ],
    };
  }
  const top = articles[0];
  const label = category ? `${category} cricket` : 'world cricket';
  const summary = `Latest across ${label} (${articles.length} stories): ${top.title}. ${top.summary || top.excerpt}`.slice(0, 360);
  const highlights = articles.slice(0, 3).map((a) => `${a.category}: ${a.title}`.slice(0, 140));
  while (highlights.length < 3) {
    highlights.push(`Desk tracks ${articles.length} current ${label} reports`);
  }
  return { summary, highlights };
}

/**
 * Generates (and caches for 5 min) a grounded briefing across the top latest news stories.
 * Uses getMandatoryLlmProvider() so it always runs real AI when PLAN2API_KEY is configured.
 */
export async function getNewsDigest(
  category: NewsCategory | null = null,
  options: { forceRefresh?: boolean } = {},
): Promise<NewsDigest> {
  const listed = await listNews({ category, limit: 10 });
  const articles = listed.articles;
  const cacheKey = category ?? '__ALL__';
  const signature = articles.map((a) => `${a.id}:${a.aiStatus}`).join(',');
  const cache = getDigestCache();
  const cached = cache.get(cacheKey);
  const now = Date.now();

  if (!options.forceRefresh && cached && cached.key === signature && cached.expiresAt > now) {
    return { ...cached.payload, cached: true };
  }

  const fallback = buildFallbackDigest(category, articles);
  let output = fallback;
  let source: 'ai' | 'fallback' = 'fallback';

  if (articles.length > 0) {
    try {
      const provider = getMandatoryLlmProvider();
      if (provider.kind === 'plan2api' && provider.generateNewsDigest) {
        const items = articles.slice(0, 8).map((a) => ({
          title: a.title,
          summary: a.summary || a.excerpt,
          category: a.category,
          source: a.sourceLabel,
        }));
        const raw = await provider.generateNewsDigest({ category, items });
        if (raw && raw.summary && raw.highlights.length === 3) {
          output = raw;
          source = 'ai';
        }
      }
    } catch (err) {
      console.error('[news] digest generation failed:', err);
    }
  }

  const payload: Omit<NewsDigest, 'cached'> = {
    summary: output.summary,
    highlights: output.highlights,
    category,
    storyCount: listed.total,
    aiCount: listed.meta.aiCount,
    source,
    generatedAt: new Date(now).toISOString(),
  };

  cache.set(cacheKey, { key: signature, expiresAt: now + 5 * 60_000, payload });
  return { ...payload, cached: false };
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
