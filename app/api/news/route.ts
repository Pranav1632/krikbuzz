import { handle, json } from '@/server/http';
import { isNewsCategory, listNews } from '@/server/services/newsService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/news?category=IPL&limit=24&source=cricbuzz -> { articles, total, category, meta }
 * Scraped cricket news (Cricbuzz + ESPNcricinfo) after the AI news desk has summarised and
 * categorised it. Rows are read from Postgres, so this stays fast even when the gateway is slow.
 */
export async function GET(req: Request): Promise<Response> {
  return handle(async () => {
    const url = new URL(req.url);
    const category = url.searchParams.get('category');
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit === null || rawLimit === '' ? undefined : Number(rawLimit);
    if (rawLimit !== null && rawLimit !== '' && (!Number.isFinite(limit) || (limit as number) < 1)) {
      return json({ error: 'VALIDATION_ERROR', message: 'limit must be a positive integer.' }, { status: 400 });
    }
    const started = Date.now();
    const payload = await listNews({ category, limit, source: url.searchParams.get('source') });
    const dur = Date.now() - started;
    return json(payload, {
      headers: {
        'Cache-Control': 'public, max-age=15, stale-while-revalidate=60',
        'X-Krikbuzz-News-Filter': payload.category ?? 'All',
        'Server-Timing': `news;dur=${dur}`,
      },
    });
  });
}

export { isNewsCategory };
