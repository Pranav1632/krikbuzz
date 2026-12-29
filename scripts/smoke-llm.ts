// Live smoke test for the configured LLM provider (Plan2API by default).
//
//   npm run smoke:llm
//
// Reads .env (PLAN2API_KEY / PLAN2API_BASE_URL / PLAN2API_MODEL), calls each of the four
// AI capabilities once with realistic inputs and runs the SAME grounding validators the
// product uses. Never prints the API key. Exits non-zero if the provider is not live.
import '../server/env';
import type { InningsFacts } from '../server/domain/cricket';
import { Plan2ApiProvider } from '../server/llm/plan2api';
import { FallbackLlmProvider, getLlmProvider } from '../server/llm/provider';
import { allowedNumbersForBall, allowedNumbersForFacts, isGroundedText } from '../server/llm/validators';
import type { WireBall } from '../server/services/ballMapper';

const ball: WireBall = {
  type: 'ball',
  seq: 8,
  cycle: 1,
  innings: 1,
  over: 1,
  ballInOver: 3,
  legalBallNo: 9,
  runs: 4,
  batRuns: 4,
  extraRuns: 0,
  extraType: null,
  isLegal: true,
  isWicket: false,
  wicketType: null,
  dismissed: null,
  batter: 'Arjun Sharma',
  nonStriker: 'Rohan Mehta',
  bowler: 'Imran Qureshi',
  score: { runs: 45, wickets: 1, overs: '1.3', legalBalls: 9, runRate: 30 },
  commentary: null,
  commentarySource: null,
  createdAt: '2026-12-26T00:00:00.000Z',
};

const facts: InningsFacts = {
  innings: 1,
  battingTeam: 'Mumbai Mavericks',
  bowlingTeam: 'Chennai Chargers',
  runs: 168,
  wickets: 6,
  legalBalls: 120,
  overs: '20.0',
  runRate: 8.4,
  target: null,
  firstInningsRuns: 168,
  topBatter: { name: 'Arjun Sharma', runs: 64, balls: 41, fours: 7, sixes: 2, out: true },
  topBowler: { name: 'Imran Qureshi', balls: 24, runs: 31, wickets: 3 },
  fours: 15,
  sixes: 6,
  extras: 9,
  dots: 41,
  result: 'innings_break',
  resultText: null,
};

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const start = Date.now();
  const value = await fn();
  return { ms: Date.now() - start, value };
}

async function main(): Promise<void> {
  const provider = getLlmProvider();
  console.log(`provider: ${provider.kind}`);
  if (provider.kind !== 'plan2api') {
    console.error('No live LLM provider active — set PLAN2API_KEY and/or RAPIDROUTER_API_KEY (and LLM_MODE=plan2api) in .env.');
    process.exitCode = 1;
    return;
  }
  const p = provider;
  if (p instanceof FallbackLlmProvider) {
    console.log(
      `primary: ${p.primary.label} (${p.primary.baseURL} · ${p.primary.model} · reasoning_effort=${p.primary.reasoningEffort ?? '(omitted)'} · max_rpm=${p.primary.maxRequestsPerMinute})\n` +
        `fallback: ${p.fallback.label} (${p.fallback.baseURL} · ${p.fallback.model} · reasoning_effort=${p.fallback.reasoningEffort ?? '(omitted)'} · max_rpm=${p.fallback.maxRequestsPerMinute} · minMaxTokens=${p.fallback.minMaxOutputTokens})\n`,
    );
  } else if (p instanceof Plan2ApiProvider) {
    console.log(
      `label: ${p.label}\nbaseURL: ${p.baseURL}\nmodel: ${p.model}\nreasoning_effort: ${p.reasoningEffort ?? '(omitted)'}\nmax_concurrency: ${p.maxConcurrency}\nmax_rpm: ${p.maxRequestsPerMinute}\nminMaxTokens: ${p.minMaxOutputTokens}\n`,
    );
  }

  const results: Record<string, unknown> = {};

  // 1) Commentary + grounding guardrail
  const commentary = await timed(() => p.generateCommentary({ ball }));
  const commentaryGrounded =
    typeof commentary.value === 'string' &&
    isGroundedText(commentary.value.trim(), allowedNumbersForBall(ball), { maxLength: 140 });
  results.commentary = { ms: commentary.ms, text: commentary.value, grounded: commentaryGrounded };

  // 2) Innings summary + 3 highlights + grounding guardrail
  const summary = await timed(() => p.generateSummary({ facts }));
  const summaryGrounded = Boolean(
    summary.value &&
      isGroundedText(summary.value.summary.trim(), allowedNumbersForFacts(facts), { maxLength: 380 }) &&
      summary.value.highlights.length === 3 &&
      summary.value.highlights.every((h) => isGroundedText(h.trim(), allowedNumbersForFacts(facts), { maxLength: 160 })),
  );
  results.summary = { ms: summary.ms, value: summary.value, grounded: summaryGrounded };

  // 3) Moderation layer 2: ordinary cricket banter should pass, abuse should block
  // The abuse sample deliberately avoids Layer-1 blocklist words so it exercises the model.
  const banter = await timed(() => p.moderateMessage({ text: 'What a terrible shot, umpire is blind today' }));
  const abuse = await timed(() =>
    p.moderateMessage({ text: 'Nobody wants you here, do everyone a favour and disappear for good' }),
  );
  results.moderation = {
    banter: { ms: banter.ms, value: banter.value, expectedBlocked: false },
    abuse: { ms: abuse.ms, value: abuse.value, expectedBlocked: true },
  };

  // 4) Ask intent routing (the model only routes; the answer is rendered from facts)
  const inScope = await timed(() => p.classifyAsk({ question: 'Who is the top scorer?', intents: ['top_scorer', 'unsupported'] }));
  const outOfScope = await timed(() =>
    p.classifyAsk({ question: 'Who will win the World Cup final next year?', intents: ['current_score', 'unsupported'] }),
  );
  results.ask = {
    inScope: { ms: inScope.ms, value: inScope.value },
    outOfScope: { ms: outOfScope.ms, value: outOfScope.value },
  };

  console.log(JSON.stringify(results, null, 2));
  const allLive =
    typeof commentary.value === 'string' &&
    summary.value !== null &&
    banter.value !== null &&
    abuse.value !== null &&
    inScope.value !== null &&
    outOfScope.value !== null;
  console.log(`\nlive calls succeeded: ${allLive ? 'YES' : 'NO (some calls returned null → callers fall back to grounded templates)'}`);
  if (!allLive) process.exitCode = 1;
}

void main();
