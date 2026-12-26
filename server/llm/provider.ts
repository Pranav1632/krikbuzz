import { MockProvider } from './mock';
import { Plan2ApiProvider } from './plan2api';
import type { LlmProvider } from './types';

const globalForLlm = globalThis as unknown as { __kbLlm?: LlmProvider; __kbLlmWarned?: boolean };

/**
 * LLM_MODE:
 *  - "plan2api": use Plan2API (OpenAI-compatible gateway, gemini/gemini-4-hydrogen-xhigh)
 *                when PLAN2API_KEY is set; falls back to mock if the key is absent
 *  - unset with PLAN2API_KEY set: auto-selects plan2api
 *  - "mock" / unset with no key: deterministic templates only (offline dev + tests)
 */
export function getLlmProvider(): LlmProvider {
  if (globalForLlm.__kbLlm) return globalForLlm.__kbLlm;
  const mode = (process.env.LLM_MODE ?? '').trim().toLowerCase();
  const key = (process.env.PLAN2API_KEY ?? '').trim();
  const wantsPlan2Api = mode === 'plan2api' || (mode === '' && key.length > 0);
  let provider: LlmProvider;
  if (wantsPlan2Api && key.length > 0) {
    provider = new Plan2ApiProvider(key);
  } else {
    if (wantsPlan2Api && !globalForLlm.__kbLlmWarned) {
      globalForLlm.__kbLlmWarned = true;
      console.warn('[llm] LLM_MODE=plan2api but PLAN2API_KEY is missing; using mock provider.');
    }
    provider = new MockProvider();
  }
  globalForLlm.__kbLlm = provider;
  return provider;
}

export function resetLlmProvider(): void {
  globalForLlm.__kbLlm = undefined;
}
