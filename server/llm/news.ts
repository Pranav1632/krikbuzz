// News understanding helpers shared by the LLM providers and the news ingestion service.
// The AI step rewrites a scraped headline/excerpt into a crisp summary, assigns one of the
// fixed categories and extracts a few tags. Everything has a deterministic fallback so the
// news feed is fully populated even when the gateway is slow or unavailable.

export const NEWS_CATEGORIES = [
  'International',
  'IPL',
  'T20 Leagues',
  'Women',
  'Domestic',
  'Analysis',
  'Other',
] as const;

export type NewsCategory = (typeof NEWS_CATEGORIES)[number];

export interface NewsAnalysisInput {
  title: string;
  excerpt: string;
  context?: string;
  storyType?: string;
  source?: string;
}

export interface NewsAnalysisOutput {
  summary: string;
  category: NewsCategory;
  tags: string[];
}

const MAX_SUMMARY_LENGTH = 240;
const MAX_TAGS = 5;

export function isNewsCategory(value: unknown): value is NewsCategory {
  return typeof value === 'string' && (NEWS_CATEGORIES as readonly string[]).includes(value);
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Keyword rules — used as the offline fallback and to sanity-check obvious mismatches. */
export function categorizeNewsText(input: NewsAnalysisInput): NewsCategory {
  const text = cleanText(`${input.title} ${input.excerpt} ${input.context ?? ''}`).toLowerCase();

  if (/\b(women|women's|wpl|wbbl|ladies)\b/.test(text)) return 'Women';
  if (/\b(ipl|indian premier league)\b/.test(text)) return 'IPL';
  if (
    /\b(bbl|big bash|psl|pakistan super league|sa20|cpl|caribbean premier league|ilt20|international league t20|the hundred|t20 blast|vitality blast|super smash|lpl|lanka premier league|mlc|major league cricket|abu dhabi t10|global t20)\b/.test(
      text,
    )
  ) {
    return 'T20 Leagues';
  }
  if (
    /\b(ranji|duleep|vijay hazare|syed mushtaq|county championship|county cricket|sheffield shield|marsh cup|domestic|state cricket|first-class cricket)\b/.test(
      text,
    )
  ) {
    return 'Domestic';
  }
  if (
    /\b(test|odis?|t20is?|world cup|champions trophy|asia cup|wtc|world test championship|tour of|series|ashes|border-gavaskar|mcg|boxing day|new zealand|australia|england|india|south africa|pakistan|bangladesh|sri lanka|west indies|afghanistan|zimbabwe|ireland|scotland|netherlands|namibia|nepal|oman|uae)\b/.test(
      text,
    )
  ) {
    return 'International';
  }
  if (
    /\b(feature|interview|opinion|analysis|explainer|column|debate|preview|report|talking points|why|how|what)\b/.test(
      `${input.storyType ?? ''} ${text}`.toLowerCase(),
    )
  ) {
    return 'Analysis';
  }
  return 'Other';
}

function deriveTags(input: NewsAnalysisInput): string[] {
  const text = cleanText(`${input.title} ${input.excerpt} ${input.context ?? ''}`);
  const tags: string[] = [];
  const context = cleanText(input.context ?? '');
  if (context && context.length <= 48) tags.push(context);
  const known = [
    'India',
    'Australia',
    'England',
    'New Zealand',
    'South Africa',
    'Pakistan',
    'Bangladesh',
    'Sri Lanka',
    'West Indies',
    'Afghanistan',
    'IPL',
    'BBL',
    'WPL',
    'Test',
    'ODI',
    'T20I',
    'Women',
    'World Cup',
    'Boxing Day Test',
  ];
  const lower = text.toLowerCase();
  for (const name of known) {
    if (tags.length >= MAX_TAGS) break;
    if (lower.includes(name.toLowerCase()) && !tags.some((tag) => tag.toLowerCase() === name.toLowerCase())) {
      tags.push(name);
    }
  }
  return tags.slice(0, MAX_TAGS);
}

/** Deterministic analysis used when the LLM returns nothing usable (or in mock mode). */
export function fallbackNewsAnalysis(input: NewsAnalysisInput): NewsAnalysisOutput {
  const title = cleanText(input.title);
  const excerpt = cleanText(input.excerpt);
  let summary = excerpt || title;
  if (excerpt && title && !excerpt.toLowerCase().startsWith(title.toLowerCase())) {
    summary = excerpt;
  }
  if (summary.length > MAX_SUMMARY_LENGTH) {
    summary = `${summary.slice(0, MAX_SUMMARY_LENGTH - 1).trimEnd()}…`;
  }
  return {
    summary,
    category: categorizeNewsText(input),
    tags: deriveTags(input),
  };
}

/**
 * Accepts a raw gateway object and returns a clean analysis, or null when it does not match
 * the contract (caller then falls back to `fallbackNewsAnalysis`).
 */
export function validateNewsAnalysis(raw: unknown, input: NewsAnalysisInput): NewsAnalysisOutput | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { summary?: unknown; category?: unknown; tags?: unknown };
  if (typeof obj.summary !== 'string') return null;
  const summary = cleanText(obj.summary);
  if (summary.length < 12 || summary.length > MAX_SUMMARY_LENGTH + 40) return null;
  if (/\b(https?:\/\/|www\.)/i.test(summary)) return null;
  if (!isNewsCategory(obj.category)) return null;
  const rawTags = Array.isArray(obj.tags) ? obj.tags : [];
  const tags: string[] = [];
  for (const tag of rawTags) {
    if (typeof tag !== 'string') continue;
    const clean = cleanText(tag).replace(/^#/, '').slice(0, 32);
    if (clean && !tags.some((existing) => existing.toLowerCase() === clean.toLowerCase())) tags.push(clean);
    if (tags.length >= MAX_TAGS) break;
  }
  if (tags.length === 0) tags.push(...deriveTags(input));
  return {
    summary: summary.slice(0, MAX_SUMMARY_LENGTH + 40),
    category: obj.category,
    tags,
  };
}
