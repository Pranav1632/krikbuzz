import { handle, json } from '@/server/http';
import { listNewsCategories } from '@/server/services/newsService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/news/categories -> { categories: [{name, count}], total, meta } */
export async function GET(): Promise<Response> {
  return handle(async () => {
    const started = Date.now();
    const payload = await listNewsCategories();
    const dur = Date.now() - started;
    return json(payload, {
      headers: {
        'Cache-Control': 'public, max-age=15, stale-while-revalidate=60',
        'Server-Timing': `news-categories;dur=${dur}`,
      },
    });
  });
}
