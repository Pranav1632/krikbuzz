// Operator/demo runtime control mutations (separate from the Round 2 fan/admin JWT API contract).
import { z } from 'zod';
import { requireAdminPanelSession } from '@/server/adminPanelAuth';
import { handle, json, readJsonBody } from '@/server/http';
import {
  getRuntimeControlsSnapshot,
  setRuntimeLlmMode,
  setRuntimeSimTargetMs,
  setSimulatorPaused,
} from '@/server/runtimeControls';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const controlsSchema = z.object({
  llmMode: z.enum(['mock', 'plan2api']).nullable().optional(),
  simTargetMs: z.number().int().min(500).max(60_000).nullable().optional(),
  simulatorPaused: z.boolean().optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handle(async () => {
    requireAdminPanelSession(req);
    const input = controlsSchema.parse(await readJsonBody(req));
    if (input.llmMode !== undefined) {
      setRuntimeLlmMode(input.llmMode);
    }
    if (input.simTargetMs !== undefined) {
      setRuntimeSimTargetMs(input.simTargetMs);
    }
    if (input.simulatorPaused !== undefined) {
      setSimulatorPaused(input.simulatorPaused);
    }
    return json({ ok: true, controls: getRuntimeControlsSnapshot() });
  });
}
