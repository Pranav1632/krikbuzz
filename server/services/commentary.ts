// Per-ball commentary queue. Runs off the broadcast path so the live feed never waits
// on an LLM. Concurrency is bounded; if the backlog grows or Gemini is slow, the grounded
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
  let text = fallbackCommentary(ball);
  let source: 'ai' | 'fallback' = 'fallback';
  try {
    const provider = getLlmProvider();
    if (provider.kind === 'gemini') {
      const raw = await provider.generateCommentary({ ball });
      if (typeof raw === 'string') {
        const cleaned = raw.trim();
        const allowed = allowedNumbersForBall(ball);
        if (isGroundedText(cleaned, allowed, { maxLength: MAX_COMMENTARY_LENGTH })) {
          text = cleaned;
          source = 'ai';
        } else {
          console.warn(`[commentary] Gemini line rejected by grounding validator for seq ${ball.seq}`);
        }
      }
    }
  } catch (err) {
    console.error('[commentary] LLM step failed, using template:', err);
  }
  await persistCommentary(matchId, ball, text, source);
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

/** Called right after a ball commits; never throws and never blocks the broadcast. */
export function enqueueCommentary(matchId: string, ball: WireBall): void {
  const now = Date.now();
  const oldest = queue[0];
  const backlogged =
    queue.length >= MAX_QUEUE_DEPTH || (oldest !== undefined && now - oldest.enqueuedAt > MAX_WAIT_MS);

  if (backlogged) {
    // Backlog guard: template immediately, skip the LLM call for this ball.
    void persistCommentary(matchId, ball, fallbackCommentary(ball), 'fallback');
    return;
  }

  queue.push({ matchId, ball, enqueuedAt: now });
  pump();
}
