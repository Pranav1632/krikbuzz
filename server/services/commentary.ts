// Per-ball commentary queue. Runs off the broadcast path so the live feed never waits
// on an LLM. Concurrency is bounded; if the backlog grows or the LLM is slow, the grounded
// deterministic template is used immediately so every ball always gets a line.
import { getBus } from '../bus';
import { query } from '../db';
import { getLlmProvider } from '../llm/provider';
import {
  allowedNumbersForBall,
  fallbackCommentary,
  isGroundedText,
} from '../llm/validators';
import type { WireBall } from './ballMapper';

const MAX_CONCURRENCY = 2;
const MAX_QUEUE_DEPTH = 20;
const MAX_WAIT_MS = 8000;
const MAX_COMMENTARY_LENGTH = 140;

interface CommentaryJob {
  matchId: string;
  ball: WireBall;
  enqueuedAt: number;
}

const queue: CommentaryJob[] = [];
let active = 0;
const idleWaiters: Array<() => void> = [];

function notifyIdle(): void {
  if (queue.length === 0 && active === 0) {
    while (idleWaiters.length > 0) idleWaiters.pop()?.();
  }
}

export function whenCommentaryIdle(): Promise<void> {
  if (queue.length === 0 && active === 0) return Promise.resolve();
  return new Promise((resolve) => idleWaiters.push(resolve));
}

async function persistCommentary(
  matchId: string,
  ball: WireBall,
  text: string,
  source: 'ai' | 'fallback',
): Promise<void> {
  try {
    const result = await query(
      `UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2`,
      [matchId, ball.seq, text, source],
    );
    if ((result.rowCount ?? 0) > 0) {
      getBus().publish({
        type: 'commentary',
        seq: ball.seq,
        matchId,
        text,
        source,
      });
    }
  } catch (err) {
    console.error('[commentary] persist failed:', err);
  }
}

async function processJob(job: CommentaryJob): Promise<void> {
  const { matchId, ball } = job;
  try {
    const provider = getLlmProvider();
    if (provider.kind !== 'plan2api') return;
    const raw = await provider.generateCommentary({ ball });
    if (typeof raw !== 'string') return;
    const cleaned = raw.trim();
    const allowed = allowedNumbersForBall(ball);
    if (isGroundedText(cleaned, allowed, { maxLength: MAX_COMMENTARY_LENGTH })) {
      await persistCommentary(matchId, ball, cleaned, 'ai');
    } else {
      console.warn(`[commentary] LLM line rejected by grounding validator for seq ${ball.seq}`);
    }
  } catch (err) {
    console.error('[commentary] LLM refinement failed, keeping deterministic line:', err);
  }
}

function pump(): void {
  while (active < MAX_CONCURRENCY && queue.length > 0) {
    const job = queue.shift() as CommentaryJob;
    active += 1;
    void processJob(job)
      .catch((err) => console.error('[commentary] job error:', err))
      .finally(() => {
        active -= 1;
        notifyIdle();
        pump();
      });
  }
  notifyIdle();
}

/**
 * Called right after a ball commits; never throws and never blocks the broadcast.
 * 1. Immediately persists & broadcasts a grounded deterministic line so commentary appears at once.
 * 2. When a live LLM provider is active and not backlogged, queues an async AI rewrite that
 *    replaces the deterministic line in place once it passes numeric grounding validation.
 */
export function enqueueCommentary(matchId: string, ball: WireBall): void {
  const now = Date.now();
  const baseLine = fallbackCommentary(ball);
  active += 1;
  const immediateWrite = persistCommentary(matchId, ball, baseLine, 'fallback').finally(() => {
    active -= 1;
    notifyIdle();
  });

  const provider = getLlmProvider();
  if (provider.kind !== 'plan2api') {
    void immediateWrite;
    return;
  }

  const oldest = queue[0];
  const backlogged =
    queue.length >= MAX_QUEUE_DEPTH || (oldest !== undefined && now - oldest.enqueuedAt > MAX_WAIT_MS);
  if (backlogged) {
    void immediateWrite;
    return;
  }

  // Ensure the deterministic base write completes before queuing the AI upgrade so the AI line
  // can never be overwritten by a slower initial fallback insert.
  active += 1;
  void immediateWrite.finally(() => {
    active -= 1;
    queue.push({ matchId, ball, enqueuedAt: Date.now() });
    pump();
  });
}
