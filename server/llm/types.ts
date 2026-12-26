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
}
