import { GeminiProvider } from './gemini';
import { MockProvider } from './mock';
import type { LlmProvider } from './types';

const globalForLlm = globalThis as unknown as { __kbLlm?: LlmProvider; __kbLlmWarned?: boolean };

/**
 * LLM_MODE:
 *  - "gemini": use Gemini 4 Hydrogen when GEMINI_API_KEY is set (falls back to mock if absent)
 *  - "mock" / unset with no key: deterministic templates only (offline dev + tests)
 */
export function getLlmProvider(): LlmProvider {
  if (globalForLlm.__kbLlm) return globalForLlm.__kbLlm;
  const mode = (process.env.LLM_MODE ?? '').trim().toLowerCase();
  const key = (process.env.GEMINI_API_KEY ?? '').trim();
  const wantsGemini = mode === 'gemini' || (mode === '' && key.length > 0);
  let provider: LlmProvider;
  if (wantsGemini && key.length > 0) {
    provider = new GeminiProvider(key);
  } else {
    if (wantsGemini && !globalForLlm.__kbLlmWarned) {
      globalForLlm.__kbLlmWarned = true;
      console.warn('[llm] LLM_MODE=gemini but GEMINI_API_KEY is missing; using mock provider.');
    }
    provider = new MockProvider();
  }
  globalForLlm.__kbLlm = provider;
  return provider;
}

export function resetLlmProvider(): void {
  globalForLlm.__kbLlm = undefined;
}
