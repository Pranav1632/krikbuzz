import { handle, json } from '@/server/http';
import { getNewsDigest, isNewsCategory } from '@/server/services/newsService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/news/summary[?category=IPL&refresh=1]
 * Returns a grounded AI briefing summarising the latest stories from the news desk.
 */
export async function GET(req: Request): Promise<Response> {
  return handle(async () => {
    const url = new URL(req.url);
    const rawCat = url.searchParams.get('category');
    const category = rawCat && isNewsCategory(rawCat) ? rawCat : null;
    const forceRefresh = url.searchParams.get('refresh') === '1';
    const digest = await getNewsDigest(category, { forceRefresh });
    return json(digest, {
      headers: {
        'Cache-Control': forceRefresh ? 'no-store' : 'public, max-age=30, stale-while-revalidate=120',
        'X-Krikbuzz-AI-Source': digest.source,
      },
    });
  });
}
