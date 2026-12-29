import { MockProvider } from './mock';
import {
  DEFAULT_MAX_REQUESTS_PER_MINUTE,
  DEFAULT_PLAN2API_MAX_CONCURRENCY,
  DEFAULT_RAPIDROUTER_BASE_URL,
  DEFAULT_RAPIDROUTER_MIN_MAX_TOKENS,
  DEFAULT_RAPIDROUTER_MIN_TIMEOUT_MS,
  DEFAULT_RAPIDROUTER_MODEL,
  Plan2ApiProvider,
} from './plan2api';
import type {
  AskRouteInput,
  AskRouteOutput,
  CommentaryInput,
  LiveAskInput,
  LiveCommentaryEnhanceInput,
  LiveCommentaryEnhanceOutput,
  LiveInsightsInput,
  LiveInsightsOutput,
  LlmProvider,
  ModerationInput,
  ModerationOutput,
  NewsAnalysisInput,
  NewsAnalysisOutput,
  NewsDigestInput,
  NewsDigestOutput,
  SummaryInput,
  SummaryOutput,
} from './types';
import { getRuntimeLlmMode } from '../runtimeControls';

function parseRapidRouterMaxConcurrency(): number {
  const raw = (process.env.RAPIDROUTER_MAX_CONCURRENCY ?? '').trim();
  if (!raw) return DEFAULT_PLAN2API_MAX_CONCURRENCY;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 1) return DEFAULT_PLAN2API_MAX_CONCURRENCY;
  return Math.min(value, 16);
}

function parseRapidRouterMaxRpm(): number {
  const raw = (process.env.RAPIDROUTER_MAX_RPM ?? '').trim();
  if (!raw) return DEFAULT_MAX_REQUESTS_PER_MINUTE;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_MAX_REQUESTS_PER_MINUTE;
  return Math.min(value, 1000);
}

/**
 * Creates the Rapid Router fallback provider using the OpenAI-compatible gateway adapter.
 * Verified live: google/gemma-4-31b-it:free ignores reasoning_effort and always spends
 * ~175-250 reasoning tokens before JSON output, so reasoning_effort defaults to omitted
 * and minMaxOutputTokens defaults to 1024.
 */
export function createRapidRouterProvider(apiKey: string): Plan2ApiProvider {
  const baseURL = (process.env.RAPIDROUTER_BASE_URL ?? DEFAULT_RAPIDROUTER_BASE_URL).trim();
  const model = (process.env.RAPIDROUTER_MODEL ?? DEFAULT_RAPIDROUTER_MODEL).trim();
  const rawEffort = process.env.RAPIDROUTER_REASONING_EFFORT;
  return new Plan2ApiProvider(apiKey, {
    label: 'rapidrouter',
    baseURL: baseURL || DEFAULT_RAPIDROUTER_BASE_URL,
    model: model || DEFAULT_RAPIDROUTER_MODEL,
    reasoningEffort: rawEffort !== undefined ? rawEffort : 'off',
    maxConcurrency: parseRapidRouterMaxConcurrency(),
    maxRequestsPerMinute: parseRapidRouterMaxRpm(),
    minMaxOutputTokens: DEFAULT_RAPIDROUTER_MIN_MAX_TOKENS,
    minTimeoutMs: DEFAULT_RAPIDROUTER_MIN_TIMEOUT_MS,
  });
}

/**
 * Chains a primary live LLM provider (Plan2API) with a secondary fallback (Rapid Router).
 * Every call tries primary first; if primary returns null or throws, it logs once and
 * retries against fallback. Keeps `kind: 'plan2api'` so existing callers treat it as live AI.
 */
export class FallbackLlmProvider implements LlmProvider {
  readonly kind = 'plan2api' as const;
  readonly primary: Plan2ApiProvider;
  readonly fallback: Plan2ApiProvider;
  private lastModel: string;

  constructor(primary: Plan2ApiProvider, fallback: Plan2ApiProvider) {
    this.primary = primary;
    this.fallback = fallback;
    this.lastModel = primary.model;
  }

  get model(): string {
    return this.lastModel;
  }

  private async runWithFallback<T>(
    op: string,
    call: (provider: Plan2ApiProvider) => Promise<T | null> | undefined,
  ): Promise<T | null> {
    try {
      const primaryResult = await call(this.primary);
      if (primaryResult !== null && primaryResult !== undefined) {
        this.lastModel = this.primary.model;
        return primaryResult;
      }
    } catch (err) {
      console.error(
        `[llm] primary (${this.primary.label}) threw on ${op}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
    console.warn(`[llm] primary (${this.primary.label}) failed for ${op}; falling back to ${this.fallback.label}`);
    try {
      const fallbackResult = await call(this.fallback);
      if (fallbackResult !== null && fallbackResult !== undefined) {
        this.lastModel = this.fallback.model;
        return fallbackResult;
      }
    } catch (err) {
      console.error(
        `[llm] fallback (${this.fallback.label}) threw on ${op}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
    return null;
  }

  generateCommentary(input: CommentaryInput): Promise<string | null> {
    return this.runWithFallback('generateCommentary', (p) => p.generateCommentary(input));
  }

  generateSummary(input: SummaryInput): Promise<SummaryOutput | null> {
    return this.runWithFallback('generateSummary', (p) => p.generateSummary(input));
  }

  moderateMessage(input: ModerationInput): Promise<ModerationOutput | null> {
    return this.runWithFallback('moderateMessage', (p) => p.moderateMessage(input));
  }

  classifyAsk(input: AskRouteInput): Promise<AskRouteOutput | null> {
    return this.runWithFallback('classifyAsk', (p) => p.classifyAsk(input));
  }

  analyzeNews(input: NewsAnalysisInput): Promise<NewsAnalysisOutput | null> {
    return this.runWithFallback('analyzeNews', (p) => p.analyzeNews(input));
  }

  generateLiveInsights(input: LiveInsightsInput): Promise<LiveInsightsOutput | null> {
    return this.runWithFallback('generateLiveInsights', (p) => p.generateLiveInsights(input));
  }

  answerLiveQuestion(input: LiveAskInput): Promise<string | null> {
    return this.runWithFallback('answerLiveQuestion', (p) => p.answerLiveQuestion(input));
  }

  generateNewsDigest(input: NewsDigestInput): Promise<NewsDigestOutput | null> {
    return this.runWithFallback('generateNewsDigest', (p) => p.generateNewsDigest(input));
  }

  enhanceLiveCommentary(input: LiveCommentaryEnhanceInput): Promise<LiveCommentaryEnhanceOutput | null> {
    return this.runWithFallback('enhanceLiveCommentary', (p) => p.enhanceLiveCommentary(input));
  }
}

export function getLlmModelLabel(provider: LlmProvider): string {
  if (provider instanceof FallbackLlmProvider) return provider.model;
  if (provider instanceof Plan2ApiProvider) return provider.model;
  if (provider.kind === 'plan2api') {
    return (
      (process.env.PLAN2API_MODEL ?? process.env.RAPIDROUTER_MODEL ?? 'plan2api').trim() || 'plan2api'
    );
  }
  return 'fallback';
}

const globalForLlm = globalThis as unknown as {
  __kbLlm?: LlmProvider;
  __kbMandatoryLlm?: LlmProvider;
  __kbLiveLlm?: LlmProvider;
  __kbLlmWarned?: boolean;
};

function readKeys(): { plan2ApiKey: string; rapidRouterKey: string } {
  return {
    plan2ApiKey: (process.env.PLAN2API_KEY ?? '').trim(),
    rapidRouterKey: (process.env.RAPIDROUTER_API_KEY ?? '').trim(),
  };
}

function getSharedLiveLlm(plan2ApiKey: string, rapidRouterKey: string): LlmProvider {
  if (!globalForLlm.__kbLiveLlm) {
    if (plan2ApiKey && rapidRouterKey) {
      globalForLlm.__kbLiveLlm = new FallbackLlmProvider(
        new Plan2ApiProvider(plan2ApiKey),
        createRapidRouterProvider(rapidRouterKey),
      );
    } else if (plan2ApiKey) {
      globalForLlm.__kbLiveLlm = new Plan2ApiProvider(plan2ApiKey);
    } else {
      globalForLlm.__kbLiveLlm = createRapidRouterProvider(rapidRouterKey);
    }
  }
  return globalForLlm.__kbLiveLlm;
}

/**
 * Per-ball commentary provider (controlled live by /admin toggle & LLM_MODE).
 * Keeping per-ball calls behind this toggle preserves API quota while other features
 * (innings summaries, news desk, moderation, Ask routing) stay AI-enabled.
 */
export function getLlmProvider(): LlmProvider {
  if (globalForLlm.__kbLlm) return globalForLlm.__kbLlm;
  const rawMode = (process.env.LLM_MODE ?? '').trim().toLowerCase();
  const effectiveMode = getRuntimeLlmMode();
  const { plan2ApiKey, rapidRouterKey } = readKeys();
  const hasAnyKey = plan2ApiKey.length > 0 || rapidRouterKey.length > 0;
  const wantsLive = effectiveMode === 'plan2api';
  let provider: LlmProvider;
  if (wantsLive && hasAnyKey) {
    provider = getSharedLiveLlm(plan2ApiKey, rapidRouterKey);
  } else {
    if ((rawMode === 'plan2api' || (rawMode === '' && wantsLive)) && !globalForLlm.__kbLlmWarned) {
      globalForLlm.__kbLlmWarned = true;
      console.warn(
        '[llm] LLM_MODE=plan2api but neither PLAN2API_KEY nor RAPIDROUTER_API_KEY is set; using mock provider.',
      );
    }
    provider = new MockProvider();
  }
  globalForLlm.__kbLlm = provider;
  return provider;
}

/**
 * Mandatory real-AI provider for non-per-ball features:
 * innings summaries, news desk analysis, chat moderation layer 2, and Ask intent routing.
 * Uses Plan2API with Rapid Router fallback (or Rapid Router alone if Plan2API is unset).
 * Ignores the /admin per-ball mock toggle whenever a live key is configured (tests stay mock).
 */
export function getMandatoryLlmProvider(): LlmProvider {
  if (globalForLlm.__kbMandatoryLlm) return globalForLlm.__kbMandatoryLlm;
  const { plan2ApiKey, rapidRouterKey } = readKeys();
  const hasAnyKey = plan2ApiKey.length > 0 || rapidRouterKey.length > 0;
  const provider: LlmProvider =
    hasAnyKey && process.env.NODE_ENV !== 'test'
      ? getSharedLiveLlm(plan2ApiKey, rapidRouterKey)
      : new MockProvider();
  globalForLlm.__kbMandatoryLlm = provider;
  return provider;
}

export function resetLlmProvider(): void {
  globalForLlm.__kbLlm = undefined;
  globalForLlm.__kbMandatoryLlm = undefined;
  globalForLlm.__kbLiveLlm = undefined;
}
