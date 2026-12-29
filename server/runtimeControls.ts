// Operator runtime controls for the /admin demo panel (separate from the Round 2 JWT API).
//
// Allows switching AI mode (mock <-> plan2api), changing demo simulator cadence (SIM_TARGET_MS),
// and pausing/resuming the simulator live without redeploying — useful to preserve API quota.
// State lives on globalThis so Next.js route handlers and the custom server's simulator loop
// share the exact same values inside one process. Overrides reset on server restart to env defaults.
import { getSimTargetMs } from './config';

export type EffectiveLlmMode = 'plan2api' | 'mock';

interface RuntimeControlsState {
  llmModeOverride: EffectiveLlmMode | null;
  simTargetMsOverride: number | null;
  simulatorPaused: boolean;
  simWakeListeners: Set<() => void>;
}

const globalForControls = globalThis as unknown as { __kbRuntimeControls?: RuntimeControlsState };

function state(): RuntimeControlsState {
  if (!globalForControls.__kbRuntimeControls) {
    globalForControls.__kbRuntimeControls = {
      llmModeOverride: null,
      simTargetMsOverride: null,
      simulatorPaused: false,
      simWakeListeners: new Set(),
    };
  }
  return globalForControls.__kbRuntimeControls;
}

export function getEnvLlmMode(): EffectiveLlmMode {
  const mode = (process.env.LLM_MODE ?? '').trim().toLowerCase();
  const hasKey = Boolean(
    (process.env.PLAN2API_KEY ?? '').trim() || (process.env.RAPIDROUTER_API_KEY ?? '').trim(),
  );
  if (mode === 'mock') return 'mock';
  if (mode === 'plan2api' || (mode === '' && hasKey)) return hasKey ? 'plan2api' : 'mock';
  return 'mock';
}

export function getRuntimeLlmMode(): EffectiveLlmMode {
  const override = state().llmModeOverride;
  if (override) return override;
  return getEnvLlmMode();
}

export function setRuntimeLlmMode(mode: EffectiveLlmMode | null): EffectiveLlmMode {
  state().llmModeOverride = mode;
  // Reset cached provider lazily without circular imports.
  const g = globalThis as unknown as { __kbLlm?: unknown };
  g.__kbLlm = undefined;
  return getRuntimeLlmMode();
}

export function getRuntimeSimTargetMs(): number {
  const override = state().simTargetMsOverride;
  if (override !== null && Number.isFinite(override)) {
    return Math.min(60_000, Math.max(500, Math.round(override)));
  }
  return getSimTargetMs();
}

export function setRuntimeSimTargetMs(ms: number | null): number {
  state().simTargetMsOverride =
    ms === null ? null : Math.min(60_000, Math.max(500, Math.round(ms)));
  notifySimWake();
  return getRuntimeSimTargetMs();
}

export function isSimulatorPaused(): boolean {
  return state().simulatorPaused;
}

export function setSimulatorPaused(paused: boolean): boolean {
  state().simulatorPaused = Boolean(paused);
  notifySimWake();
  return state().simulatorPaused;
}

export function onSimulatorControlChange(listener: () => void): () => void {
  const listeners = state().simWakeListeners;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifySimWake(): void {
  for (const listener of state().simWakeListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export interface RuntimeControlsSnapshot {
  llmMode: EffectiveLlmMode;
  llmModeOverridden: boolean;
  envLlmMode: EffectiveLlmMode;
  hasPlan2ApiKey: boolean;
  plan2ApiModel: string;
  hasRapidRouterKey: boolean;
  rapidRouterModel: string;
  simTargetMs: number;
  simTargetMsOverridden: boolean;
  envSimTargetMs: number;
  simulatorPaused: boolean;
}

export function getRuntimeControlsSnapshot(): RuntimeControlsSnapshot {
  const s = state();
  return {
    llmMode: getRuntimeLlmMode(),
    llmModeOverridden: s.llmModeOverride !== null,
    envLlmMode: getEnvLlmMode(),
    hasPlan2ApiKey: Boolean((process.env.PLAN2API_KEY ?? '').trim()),
    plan2ApiModel: (process.env.PLAN2API_MODEL ?? 'gemini/gemini-4-hydrogen-xhigh').trim(),
    hasRapidRouterKey: Boolean((process.env.RAPIDROUTER_API_KEY ?? '').trim()),
    rapidRouterModel: (process.env.RAPIDROUTER_MODEL ?? 'google/gemma-4-31b-it:free').trim(),
    simTargetMs: getRuntimeSimTargetMs(),
    simTargetMsOverridden: s.simTargetMsOverride !== null,
    envSimTargetMs: getSimTargetMs(),
    simulatorPaused: s.simulatorPaused,
  };
}
