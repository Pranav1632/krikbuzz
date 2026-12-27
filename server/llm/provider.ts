import { MockProvider } from './mock';
import { Plan2ApiProvider } from './plan2api';
import type { LlmProvider } from './types';
import { getRuntimeLlmMode } from '../runtimeControls';

const globalForLlm = globalThis as unknown as { __kbLlm?: LlmProvider; __kbLlmWarned?: boolean };

/**
 * LLM_MODE (can also be toggled live from the /admin operator panel):
 *  - "plan2api": use Plan2API (OpenAI-compatible gateway, gemini/gemini-4-hydrogen-xhigh)
 *                when PLAN2API_KEY is set; falls back to mock if the key is absent
 *  - unset with PLAN2API_KEY set: auto-selects plan2api
 *  - "mock" / unset with no key: deterministic templates only (offline dev + tests)
 */
export function getLlmProvider(): LlmProvider {
  if (globalForLlm.__kbLlm) return globalForLlm.__kbLlm;
  const rawMode = (process.env.LLM_MODE ?? '').trim().toLowerCase();
  const effectiveMode = getRuntimeLlmMode();
  const key = (process.env.PLAN2API_KEY ?? '').trim();
  const wantsPlan2Api = effectiveMode === 'plan2api';
  let provider: LlmProvider;
  if (wantsPlan2Api && key.length > 0) {
    provider = new Plan2ApiProvider(key);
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

export function resetLlmProvider(): void {
  globalForLlm.__kbLlm = undefined;
}
