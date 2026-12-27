import type {
  CommentaryInput,
  LlmProvider,
  ModerationInput,
  ModerationOutput,
  NewsAnalysisInput,
  NewsAnalysisOutput,
  SummaryInput,
  SummaryOutput,
} from './types';
import { fallbackCommentary } from './validators';
import { fallbackSummary } from './templates';
import { fallbackNewsAnalysis } from './news';

/**
 * Deterministic offline/test provider. Uses the same template fallbacks that production uses
 * whenever the LLM is slow, throttled, or fails grounding validation.
 */
export class MockProvider implements LlmProvider {
  readonly kind = 'mock' as const;

  async generateCommentary(input: CommentaryInput): Promise<string | null> {
    return fallbackCommentary(input.ball);
  }

  async generateSummary(input: SummaryInput): Promise<SummaryOutput | null> {
    return fallbackSummary(input.facts);
  }

  async moderateMessage(_input: ModerationInput): Promise<ModerationOutput | null> {
    // Layer-1 blocklist still runs before this; mock allows everything else.
    return { blocked: false, category: null };
  }

  async classifyAsk(): Promise<null> {
    return null;
  }

  async analyzeNews(input: NewsAnalysisInput): Promise<NewsAnalysisOutput | null> {
    return fallbackNewsAnalysis(input);
  }

  async generateLiveInsights(): Promise<null> {
    return null;
  }

  async answerLiveQuestion(): Promise<null> {
    return null;
  }

  async generateNewsDigest(): Promise<null> {
    return null;
  }

  async enhanceLiveCommentary(): Promise<null> {
    return null;
  }
}
