// Client-side types for the real-data portal (live scores from Cricbuzz + news desk).
// Plain JSON shapes mirroring the server DTOs; no server imports so this is safe in client bundles.

export type LiveStateGroup = 'live' | 'break' | 'upcoming' | 'completed';

export interface LiveTeamRef {
  id: number | null;
  name: string;
  shortName: string;
}

export interface LiveInningsScore {
  inningsId: number;
  teamId: number | null;
  teamName: string;
  shortName: string;
  runs: number;
  wickets: number;
  overs: number;
  ballNbr: number | null;
  isDeclared: boolean;
}

export interface LiveMatch {
  id: string;
  source: 'cricbuzz';
  sourceId: number;
  seriesId: number | null;
  seriesName: string;
  matchDesc: string;
  matchFormat: string;
  matchType: string;
  state: string;
  stateGroup: LiveStateGroup;
  status: string;
  startDate: number | null;
  endDate: number | null;
  venue: string | null;
  team1: LiveTeamRef;
  team2: LiveTeamRef;
  scores: LiveInningsScore[];
  currentInningsId: number | null;
  updatedAt: number;
}

export interface LiveCacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  staleServed: number;
  errors: number;
  upstreamCalls: number;
  upstreamErrors: number;
  totalUpstreamMs: number;
}

export type LiveCacheOutcome = 'fresh' | 'miss' | 'stale' | 'snapshot' | 'empty';

export interface LiveMeta {
  source: 'cricbuzz';
  servedAt: number;
  fetchedAt: number | null;
  cache: LiveCacheOutcome;
  cacheAgeMs: number;
  stale: boolean;
  pollIntervalMs: number;
  stats: LiveCacheStats;
  breaker: { state: 'closed' | 'open' | 'half-open'; failures: number; retryInMs: number } | null;
  lastError: string | null;
  lastSuccessAt: number | null;
}

export interface LiveMatchesResponse {
  matches: LiveMatch[];
  meta: LiveMeta;
}

export interface LiveBatter {
  id: number | null;
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  outDesc: string | null;
  isStriker: boolean;
}

export interface LiveBowler {
  id: number | null;
  name: string;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
  wides?: number;
  noBalls?: number;
}

export interface LiveCommentaryItem {
  key: string;
  type: 'commentary' | 'over-separator' | 'other';
  inningsId: number | null;
  over: number | null;
  ball: number | null;
  ballMetric: string | null;
  text: string;
  timestamp: number;
  isWicket: boolean;
  isBoundary: boolean;
  overSummary?: string | null;
  overRuns?: number | null;
}

export interface LiveScorecardInnings {
  inningsId: number;
  teamName: string;
  shortName: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  extras: number;
  extrasDetail: string | null;
  batsmen: LiveBatter[];
  bowlers: LiveBowler[];
  yetToBat: string[];
}

export interface LiveMiniScore {
  inningsId: number;
  batTeamId: number | null;
  batTeamName: string;
  batTeamShortName: string;
  runs: number;
  wickets: number;
  overs: string;
  target: number | null;
  maxOvers: number | null;
  currentRunRate: number | null;
  requiredRunRate: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  striker: LiveBatter | null;
  nonStriker: LiveBatter | null;
  bowler: LiveBowler | null;
  lastWicket: string | null;
  recentOvsStats: string | null;
  partnership: string | null;
}

export interface LiveMatchDetail extends LiveMatch {
  header: {
    description: string;
    format: string;
    state: string;
    status: string;
    complete: boolean;
    seriesName: string;
    venue: string | null;
    toss: string | null;
    result: string | null;
  };
  miniscore: LiveMiniScore | null;
  commentary: LiveCommentaryItem[];
  scorecard: LiveScorecardInnings[];
  fetchedAt: number;
}

export interface LiveMatchDetailResponse {
  match: LiveMatchDetail;
  meta: LiveMeta;
}

export const NEWS_CATEGORY_NAMES = [
  'International',
  'IPL',
  'T20 Leagues',
  'Women',
  'Domestic',
  'Analysis',
  'Other',
] as const;

export type NewsCategory = (typeof NEWS_CATEGORY_NAMES)[number];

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
  aiStatus: 'pending' | 'ai' | 'fallback';
  aiModel: string | null;
  fetchedAt: string;
  analyzedAt: string | null;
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

export interface NewsListResponse {
  articles: NewsArticle[];
  total: number;
  category: NewsCategory | null;
  meta: NewsMeta;
}

export interface NewsCategoryCount {
  name: NewsCategory;
  count: number;
}

export interface NewsCategoriesResponse {
  categories: NewsCategoryCount[];
  total: number;
  meta: NewsMeta;
}

export interface NewsDigestResponse {
  summary: string;
  highlights: string[];
  category: NewsCategory | null;
  storyCount: number;
  aiCount: number;
  source: 'ai' | 'fallback';
  generatedAt: string;
  cached: boolean;
}

export interface LiveWinProbability {
  team1Name: string;
  team1Short: string;
  team1Pct: number;
  team2Name: string;
  team2Short: string;
  team2Pct: number;
  favoredShort: string | null;
  confidence: 'High' | 'Moderate' | 'Even';
  basis: string;
}

export interface LiveProjectionPoint {
  over: number;
  actual: number | null;
  projectedLow: number;
  projectedMid: number;
  projectedHigh: number;
  par: number;
}

export interface LiveOverBar {
  over: number;
  runs: number;
  bucket: '0-5' | '6-10' | '11+';
  hasWicket: boolean;
}

export interface LiveNextOverPrediction {
  nextOver: number | null;
  recommended: '0-5' | '6-10' | '11+';
  probabilities: Array<{ bucket: '0-5' | '6-10' | '11+'; pct: number }>;
  rationale: string;
}

export interface LiveMatchAnalytics {
  formatLabel: string;
  maxOvers: number;
  parRate: number;
  currentRuns: number;
  currentWickets: number;
  currentOvers: number;
  currentRunRate: number;
  projectedScore: { low: number; mid: number; high: number } | null;
  winProbability: LiveWinProbability;
  projection: LiveProjectionPoint[];
  recentOvers: LiveOverBar[];
  nextOverPrediction: LiveNextOverPrediction;
  topBatter: { name: string; team: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: number } | null;
  topBowler: { name: string; team: string; wickets: number; runs: number; overs: string; economy: number } | null;
  totalBoundaries: { fours: number; sixes: number };
}

export interface LiveMatchInsightsResponse {
  matchId: string;
  summary: string;
  highlights: string[];
  tacticalNote: string;
  source: 'ai' | 'fallback';
  model: string | null;
  analytics: LiveMatchAnalytics;
  generatedAt: string;
  cached: boolean;
}

export interface LiveAskToolTrace {
  tool: string;
  ms: number;
  ok: boolean;
}

export interface LiveAskResponse {
  answer: string;
  tools: LiveAskToolTrace[];
  mode: 'single' | 'parallel' | 'compare' | 'llm' | 'refusal';
  latencyMs: number;
  source: 'tools' | 'ai' | 'fallback';
}

export interface LiveCommentaryAiResponse {
  matchId: string;
  matchLabel: string;
  enhanced: Record<string, { text: string; source: 'ai' | 'fallback' }>;
  source: 'ai' | 'fallback';
  cached: boolean;
}

export interface MatchLoveSummaryResponse {
  counts: Record<string, number>;
  lovedByMe: string[];
  detectedCountry: string;
}
