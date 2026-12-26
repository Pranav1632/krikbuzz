import { afterAll, describe, expect, it } from 'vitest';
import { query } from '../server/db';
import { ApiError } from '../server/http';
import {
  NEWS_CATEGORIES,
  categorizeNewsText,
  fallbackNewsAnalysis,
  validateNewsAnalysis,
  type NewsAnalysisInput,
} from '../server/llm/news';
import {
  analyzePendingNews,
  listNews,
  listNewsCategories,
  NEWS_CATEGORIES as SERVICE_CATEGORIES,
} from '../server/services/newsService';

const base: NewsAnalysisInput = { title: 'India beat Australia at the MCG', excerpt: 'A superb chase in Melbourne.' };

describe('news categorisation fallback', () => {
  it('routes obvious stories into the right bucket', () => {
    expect(categorizeNewsText({ title: 'WPL auction: five uncapped players to watch', excerpt: '' })).toBe('Women');
    expect(categorizeNewsText({ title: 'CSK retain their core ahead of IPL 2027', excerpt: '' })).toBe('IPL');
    expect(categorizeNewsText({ title: 'BBL: Sixers edge Heat in a thriller', excerpt: '' })).toBe('T20 Leagues');
    expect(categorizeNewsText({ title: 'Ranji Trophy round-up: Mumbai on top', excerpt: '' })).toBe('Domestic');
    expect(categorizeNewsText({ title: 'India seal series with clinical chase', excerpt: 'Test win at the MCG' })).toBe('International');
    expect(categorizeNewsText({ title: 'The tactics behind modern powerplay batting', excerpt: '', storyType: 'Feature' })).toBe('Analysis');
    expect(categorizeNewsText({ title: 'Board confirms new playing conditions', excerpt: '' })).toBe('Other');
  });

  it('prefers Women over IPL when both appear', () => {
    expect(categorizeNewsText({ title: 'WPL and IPL double-header announced', excerpt: '' })).toBe('Women');
  });

  it('serves the same canonical category list to the service and LLM layers', () => {
    expect(SERVICE_CATEGORIES).toEqual(NEWS_CATEGORIES);
    expect(NEWS_CATEGORIES).toContain('International');
    expect(NEWS_CATEGORIES).toContain('Other');
  });
});

describe('fallbackNewsAnalysis', () => {
  it('uses the excerpt as the summary and derives context/tags', () => {
    const out = fallbackNewsAnalysis({
      title: 'India seal series with clinical chase',
      excerpt: 'Virat Kohli made an unbeaten 82 as India chased 261 in the Boxing Day Test at the MCG.',
      context: 'India tour of Australia, 2026-27',
      source: 'ESPNcricinfo',
    });
    expect(out.category).toBe('International');
    expect(out.summary).toBe('Virat Kohli made an unbeaten 82 as India chased 261 in the Boxing Day Test at the MCG.');
    expect(out.tags).toContain('India tour of Australia, 2026-27');
    expect(out.tags).toContain('India');
    expect(out.tags).toContain('Australia');
    expect(out.tags).toContain('Test');
    expect(out.tags.length).toBeLessThanOrEqual(5);
  });

  it('falls back to the headline and truncates very long text to 240 chars', () => {
    const long = `${'A'.repeat(400)}`;
    const out = fallbackNewsAnalysis({ title: 'Headline only', excerpt: long });
    expect(out.summary.length).toBe(240);
    expect(out.summary.endsWith('…')).toBe(true);
    const titleOnly = fallbackNewsAnalysis({ title: 'Headline only', excerpt: '' });
    expect(titleOnly.summary).toBe('Headline only');
  });
});

describe('validateNewsAnalysis', () => {
  it('accepts a well-formed model response and cleans tags', () => {
    const out = validateNewsAnalysis(
      {
        summary: '  India chased down 261 on day four at the MCG to seal the series.  ',
        category: 'International',
        tags: ['#India', 'India', ' Test ', 42, ''],
      },
      base,
    );
    expect(out).toEqual({
      summary: 'India chased down 261 on day four at the MCG to seal the series.',
      category: 'International',
      tags: ['India', 'Test'],
    });
  });

  it('fills derived tags when the model returns none and rejects bad payloads', () => {
    const out = validateNewsAnalysis({ summary: 'A crisp valid summary of the match.', category: 'IPL', tags: [] }, base);
    expect(out?.tags.length).toBeGreaterThan(0);

    expect(validateNewsAnalysis(null, base)).toBeNull();
    expect(validateNewsAnalysis('text', base)).toBeNull();
    expect(validateNewsAnalysis({ summary: 'short', category: 'IPL', tags: [] }, base)).toBeNull();
    expect(validateNewsAnalysis({ summary: 'x'.repeat(300), category: 'IPL', tags: [] }, base)).toBeNull();
    expect(validateNewsAnalysis({ summary: 'Read more at https://example.com now', category: 'IPL', tags: [] }, base)).toBeNull();
    expect(validateNewsAnalysis({ summary: 'A crisp valid summary of the match.', category: 'Celebrity Gossip', tags: [] }, base)).toBeNull();
  });
});

const insertedIds: string[] = [];

function articleRow(id: string, overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: `test:${id}`,
    source: 'cricbuzz',
    source_label: 'Cricbuzz',
    title: 'Chennai retain their core ahead of IPL 2027',
    url: `https://example.test/news/${id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    image_url: null,
    excerpt: 'The five-time champions kept faith in their senior spinners.',
    context: 'IPL 2027',
    story_type: 'Reports',
    summary: 'The five-time champions kept faith in their senior spinners.',
    category: 'IPL',
    tags: ['IPL'],
    published_at: '2026-12-26T10:00:00.000Z',
    published_label: '2h ago',
    ai_status: 'pending',
    ai_model: null,
    fetched_at: '2026-12-26T12:00:00.000Z',
    analyzed_at: null,
    ...overrides,
  };
}

async function insertTestArticle(row: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(row);
  const values = Object.values(row);
  const cols = keys.map((key) => (key === 'tags' ? 'tags' : key));
  const placeholders = keys.map((key, i) => (key === 'tags' ? `$${i + 1}::jsonb` : `$${i + 1}`));
  await query(
    `INSERT INTO news_articles (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`,
    values.map((value) => (typeof value === 'object' && value !== null ? JSON.stringify(value) : value)),
  );
  insertedIds.push(String(row.id));
}

afterAll(async () => {
  if (insertedIds.length > 0) {
    await query(`DELETE FROM news_articles WHERE id = ANY($1::text[])`, [insertedIds]);
  }
});

describe('news desk service (Postgres + deterministic mock provider)', () => {
  it('lists articles, filters by category and leaves the table clean for other tests', async () => {
    // Start from a clean news table so counts and totals are deterministic.
    await query(`DELETE FROM news_articles`);
    await insertTestArticle(articleRow('ipl-1', { published_at: '2026-12-26T10:00:00.000Z' }));
    await insertTestArticle(
      articleRow('intl-1', {
        title: 'Australia stumble on rain-marred opening day at MCG',
        excerpt: 'Rain washed out the final session in Melbourne.',
        context: 'New Zealand tour of Australia, 2026-27',
        category: 'International',
        tags: ['Australia', 'New Zealand'],
        published_at: '2026-12-26T11:00:00.000Z',
        ai_status: 'ai',
        ai_model: 'test-model',
        analyzed_at: '2026-12-26T11:05:00.000Z',
      }),
    );

    const all = await listNews();
    expect(all.total).toBe(2);
    expect(all.category).toBeNull();
    expect(all.articles.map((a) => a.title)).toEqual([
      'Australia stumble on rain-marred opening day at MCG',
      'Chennai retain their core ahead of IPL 2027',
    ]);
    expect(all.articles[0]).toMatchObject({
      id: 'test:intl-1',
      sourceLabel: 'Cricbuzz',
      category: 'International',
      tags: ['Australia', 'New Zealand'],
      aiStatus: 'ai',
      aiModel: 'test-model',
    });

    const ipl = await listNews({ category: 'ipl' }); // case-insensitive
    expect(ipl.category).toBe('IPL');
    expect(ipl.articles.map((a) => a.id)).toEqual(['test:ipl-1']);

    const limited = await listNews({ limit: 1 });
    expect(limited.articles).toHaveLength(1);
    expect(limited.total).toBe(2);

    await expect(listNews({ category: 'Celebrity Gossip' })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_CATEGORY',
    });
    await expect(listNews({ category: 'Bogus' })).rejects.toBeInstanceOf(ApiError);

    const cats = await listNewsCategories();
    expect(cats.total).toBe(2);
    expect(cats.categories.find((c) => c.name === 'IPL')?.count).toBe(1);
    expect(cats.categories.find((c) => c.name === 'International')?.count).toBe(1);
    expect(cats.categories.find((c) => c.name === 'Women')?.count).toBe(0);
    expect(cats.categories.map((c) => c.name)).toEqual([...NEWS_CATEGORIES]);
  });

  it('analyses pending rows with the provider and marks them with a status', async () => {
    await query(`DELETE FROM news_articles`);
    await insertTestArticle(articleRow('pending-ipl'));
    await insertTestArticle(
      articleRow('pending-domestic', {
        title: 'Ranji Trophy round-up: Mumbai on top',
        excerpt: 'Mumbai reduced the visitors to 180 for 7 on day one.',
        context: 'Ranji Trophy 2026-27',
        category: 'Other',
      }),
    );

    const previous = process.env.NEWS_DISABLED;
    process.env.NEWS_DISABLED = 'false';
    try {
      const processed = await analyzePendingNews(5);
      // The mock provider resolves synchronously => both pending rows are handled.
      expect(processed).toBe(2);
    } finally {
      process.env.NEWS_DISABLED = previous;
    }

    const all = await listNews();
    const ipl = all.articles.find((a) => a.id === 'test:pending-ipl');
    const domestic = all.articles.find((a) => a.id === 'test:pending-domestic');
    expect(ipl?.aiStatus).toBe('fallback');
    expect(ipl?.category).toBe('IPL');
    expect(ipl?.analyzedAt).not.toBeNull();
    expect(domestic?.category).toBe('Domestic'); // re-derived by the fallback classifier
    expect(domestic?.summary.length).toBeGreaterThan(10);
    expect(all.meta.pending).toBe(0);
    expect(all.meta.fallbackCount).toBe(2);
  });
});
