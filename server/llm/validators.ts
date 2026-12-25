import type { InningsFacts } from '../domain/cricket';
import type { WireBall } from '../services/ballMapper';

/** Deterministic template commentary built ONLY from the ball's own fields. */
export function fallbackCommentary(ball: WireBall): string {
  const { batter, bowler, runs, batRuns, extraType, isWicket, wicketType } = ball;
  if (isWicket) {
    switch (wicketType) {
      case 'caught':
        return `Wicket! ${batter} is caught off ${bowler}. ${ball.score.runs}/${ball.score.wickets}`;
      case 'lbw':
        return `Wicket! ${batter} is trapped lbw by ${bowler}. ${ball.score.runs}/${ball.score.wickets}`;
      case 'stumped':
        return `Wicket! ${batter} is stumped off ${bowler}. ${ball.score.runs}/${ball.score.wickets}`;
      default:
        return `Wicket! ${batter} is bowled by ${bowler}. ${ball.score.runs}/${ball.score.wickets}`;
    }
  }
  if (extraType === 'wide') {
    return `Wide called on ${bowler}, one extra run.`;
  }
  if (extraType === 'noball') {
    return batRuns === 4
      ? `No-ball and four! ${batter} cashes in off ${bowler}.`
      : `No-ball called on ${bowler}.`;
  }
  if (extraType === 'bye' || extraType === 'legbye') {
    return `${extraType === 'bye' ? 'Bye' : 'Leg bye'}, one run off ${bowler}.`;
  }
  if (batRuns === 6) return `SIX! ${batter} launches ${bowler} over the ropes.`;
  if (batRuns === 4) return `FOUR! ${batter} finds the boundary off ${bowler}.`;
  if (runs === 0) return `Dot ball — ${bowler} keeps ${batter} quiet.`;
  if (runs === 1) return `${batter} nudges ${bowler} for a single.`;
  if (runs === 2) return `${batter} comes back for two off ${bowler}.`;
  return `${batter} runs hard for three off ${bowler}.`;
}

/** Numbers that may legitimately appear in copy about a delivery (ball data + display over). */
export function allowedNumbersForBall(ball: WireBall): Set<string> {
  const values: unknown[] = [
    ball.seq,
    ball.cycle,
    ball.innings,
    ball.over,
    ball.over + 1, // display over number (0-based over + 1)
    ball.ballInOver,
    ball.legalBallNo,
    ball.runs,
    ball.batRuns,
    ball.extraRuns,
    ball.score.runs,
    ball.score.wickets,
    ball.score.legalBalls,
    ball.score.runRate,
    ball.score.overs,
  ];
  return numberSetFromValues(values);
}

export function allowedNumbersForFacts(facts: InningsFacts): Set<string> {
  return numberSetFromValues([facts]);
}

export function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 100) / 100);
}

/**
 * Collects every number-like token that appears anywhere in the supplied facts.
 * Strings such as overs "12.4" contribute "12.4"; "20.0" also contributes "20".
 */
export function numberSetFromValues(values: unknown[]): Set<string> {
  const set = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === 'number') {
      if (Number.isFinite(value)) set.add(formatNumber(value));
      return;
    }
    if (typeof value === 'string') {
      for (const match of value.matchAll(/\d+(?:\.\d+)?/g)) {
        const token = match[0];
        set.add(token);
        if (/^\d+\.0+$/.test(token)) set.add(token.split('.')[0]);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value as Record<string, unknown>)) visit(item);
    }
  };
  for (const value of values) visit(value);
  return set;
}

export interface GroundingOptions {
  maxLength: number;
  allowNewlines?: boolean;
}

/**
 * Guardrail against hallucinated stats: rejects URLs/markup, over-long output,
 * and ANY numeric token that is not present in the supplied facts.
 */
export function isGroundedText(
  text: unknown,
  allowedNumbers: Set<string>,
  options: GroundingOptions,
): text is string {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > options.maxLength) return false;
  if (/https?:\/\/|www\.|<[^>]+>|```/i.test(trimmed)) return false;
  if (!options.allowNewlines && /[\r\n]/.test(trimmed)) return false;
  const tokens = trimmed.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const token of tokens) {
    if (!allowedNumbers.has(token)) return false;
  }
  return true;
}
