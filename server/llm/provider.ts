import { MockProvider } from './mock';
import { Plan2ApiProvider } from './plan2api';
import type { LlmProvider } from './types';
import { getRuntimeLlmMode } from '../runtimeControls';

const globalForLlm = globalThis as unknown as {
  __kbLlm?: LlmProvider;
  __kbMandatoryLlm?: LlmProvider;
  __kbPlan2Api?: Plan2ApiProvider;
  __kbLlmWarned?: boolean;
};

function getSharedPlan2Api(key: string): Plan2ApiProvider {
  if (!globalForLlm.__kbPlan2Api) {
    globalForLlm.__kbPlan2Api = new Plan2ApiProvider(key);
  }
  return globalForLlm.__kbPlan2Api;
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
  const key = (process.env.PLAN2API_KEY ?? '').trim();
  const wantsPlan2Api = effectiveMode === 'plan2api';
  let provider: LlmProvider;
  if (wantsPlan2Api && key.length > 0) {
    provider = getSharedPlan2Api(key);
  } else {
    if ((rawMode === 'plan2api' || (rawMode === '' && wantsPlan2Api)) && !globalForLlm.__kbLlmWarned) {
      globalForLlm.__kbLlmWarned = true;
      console.warn('[llm] LLM_MODE=plan2api but PLAN2API_KEY is missing; using mock provider.');
    }
    provider = new MockProvider();
  }
  globalForLlm.__kbLlm = provider;
  return provider;
}

/**
 * Mandatory real-AI provider for non-per-ball features:
 * innings summaries, news desk analysis, chat moderation layer 2, and Ask intent routing.
 * Ignores the /admin per-ball mock toggle whenever PLAN2API_KEY is configured (tests stay mock).
 */
export function getMandatoryLlmProvider(): LlmProvider {
  if (globalForLlm.__kbMandatoryLlm) return globalForLlm.__kbMandatoryLlm;
  const key = (process.env.PLAN2API_KEY ?? '').trim();
  const provider: LlmProvider =
    key.length > 0 && process.env.NODE_ENV !== 'test'
      ? getSharedPlan2Api(key)
      : new MockProvider();
  globalForLlm.__kbMandatoryLlm = provider;
  return provider;
}

export function resetLlmProvider(): void {
  globalForLlm.__kbLlm = undefined;
  globalForLlm.__kbMandatoryLlm = undefined;
  globalForLlm.__kbPlan2Api = undefined;
}
