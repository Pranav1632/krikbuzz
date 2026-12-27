import type { InningsFacts } from '../domain/cricket';
import type { WireBall } from '../services/ballMapper';
import type { NewsAnalysisInput, NewsAnalysisOutput } from './news';

export type { NewsAnalysisInput, NewsAnalysisOutput } from './news';

export interface CommentaryInput {
  ball: WireBall;
}

export interface SummaryInput {
  facts: InningsFacts;
}

export interface SummaryOutput {
  summary: string;
  highlights: string[];
}

export interface ModerationInput {
  text: string;
}

export interface ModerationOutput {
  blocked: boolean;
  category: string | null;
}

export interface AskRouteInput {
  question: string;
  intents: string[];
}

export interface AskRouteOutput {
  intent: string;
  answerable: boolean;
  params?: Record<string, string>;
}

export interface LiveInsightsInput {
  snapshot: Record<string, unknown>;
}

export interface LiveInsightsOutput {
  summary: string;
  highlights: string[];
  tacticalNote: string;
}

export interface LiveAskInput {
  question: string;
  snapshot: Record<string, unknown>;
}

export interface NewsDigestInput {
  category: string | null;
  items: Array<{ title: string; summary: string; category: string; source: string }>;
}

export interface NewsDigestOutput {
  summary: string;
  highlights: string[];
}

export interface LiveCommentaryEnhanceInput {
  matchLabel: string;
  lines: Array<{ key: string; text: string; isWicket: boolean; isBoundary: boolean }>;
}

export interface LiveCommentaryEnhanceOutput {
  lines: Array<{ key: string; text: string }>;
}

export interface LlmProvider {
  readonly kind: 'mock' | 'plan2api';
  /** One-line commentary candidate (validated by caller before use). */
  generateCommentary(input: CommentaryInput): Promise<string | null>;
  generateSummary(input: SummaryInput): Promise<SummaryOutput | null>;
  /** Second-layer abuse moderation. Null => unavailable => fail-safe to Layer-1 verdict. */
  moderateMessage(input: ModerationInput): Promise<ModerationOutput | null>;
  /** Maps free-form question to a whitelisted intent. Null => unavailable. */
  classifyAsk(input: AskRouteInput): Promise<AskRouteOutput | null>;
  /**
   * Summarises + categorises a scraped cricket news item. Null => unavailable, caller keeps the
   * deterministic fallback analysis.
   */
  analyzeNews(input: NewsAnalysisInput): Promise<NewsAnalysisOutput | null>;
  /** Grounded AI match summary + 3 highlights + tactical outlook for a real live match. */
  generateLiveInsights?(input: LiveInsightsInput): Promise<LiveInsightsOutput | null>;
  /** Grounded AI answer for a real live match question using only the match snapshot. */
  answerLiveQuestion?(input: LiveAskInput): Promise<string | null>;
  /** Grounded AI digest summarising the top cricket news stories. */
  generateNewsDigest?(input: NewsDigestInput): Promise<NewsDigestOutput | null>;
  /** Optional batch rewrite adding vivid grounded AI commentary to recent live match lines. */
  enhanceLiveCommentary?(input: LiveCommentaryEnhanceInput): Promise<LiveCommentaryEnhanceOutput | null>;
}
