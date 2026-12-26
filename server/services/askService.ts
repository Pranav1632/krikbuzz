import { query } from '../db';
import type { MatchState } from '../domain/cricket';
import {
  BALLS_PER_OVER,
  OVERS_PER_INNINGS,
  TOTAL_BALLS_PER_INNINGS,
  calcRunRate,
  oversString,
  predictionWindow,
} from '../domain/cricket';
import { ApiError } from '../http';
import { getLlmProvider } from '../llm/provider';
import { isGroundedText, numberSetFromValues } from '../llm/validators';
import type { WireBall } from './ballMapper';
import { getLastBalls, getMatchRow } from './matchService';
import type { LeaderboardEntry } from './predictionService';
import { getLeaderboardTop } from './predictionService';
import { listSummaries, type SummaryDTO } from './summaryService';

export const ASK_MAX_LENGTH = 300;

export const CANONICAL_REFUSAL =
  "I can only answer from the stored data for this match — the live score, player stats, overs, predictions and results. I can't answer that.";

const HELPFUL_HINT =
  'Ask me about the live score, run rate, target, top scorer, most wickets, recent balls, an over, the innings summary, prediction window or the fan leaderboard.';

const ALLOWED_INTENTS = [
  'current_score',
  'run_rate',
  'target',
  'top_scorer',
  'most_wickets',
  'batter_stats',
  'bowler_stats',
  'recent_balls',
  'over_runs',
  'innings_summary',
  'leaderboard_top',
  'prediction_window',
  'unsupported',
] as const;

type AskIntent = (typeof ALLOWED_INTENTS)[number] | 'help' | 'last_wicket' | 'dispatch_refusal';

interface AskFacts {
  matchId: string;
  cycle: number;
  state: MatchState;
  summaries: SummaryDTO[];
  leaderboard: LeaderboardEntry[];
  recentBalls: WireBall[];
}

interface Route {
  intent: AskIntent;
  params: Record<string, string>;
}

interface BuiltAnswer {
  text: string;
  extraNumbers?: Array<number | string | null | undefined>;
}

async function loadFacts(matchId: string): Promise<AskFacts> {
  const row = await getMatchRow(matchId);
  if (!row) {
    throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
  }
  const [summaries, leaderboard, recentBalls] = await Promise.all([
    listSummaries(matchId, 4),
    getLeaderboardTop(matchId, 5),
    getLastBalls(matchId, 8),
  ]);
  return { matchId, cycle: Number(row.cycle), state: row.state, summaries, leaderboard, recentBalls };
}

// ── Grounding guardrail ──────────────────────────────────────────────────

function groundingContext(facts: AskFacts): unknown {
  const s = facts.state;
  return {
    score: [s.runs, s.wickets, s.legalBalls, s.deliveriesInOver, s.innings, s.target, s.firstInnings],
    teamStats: s.teamStats,
    batters: Object.values(s.batters),
    bowlerStats: Object.values(s.bowlerStats),
    summaries: facts.summaries.map((item) => item.facts),
    leaderboard: facts.leaderboard,
    recentBalls: facts.recentBalls.map((b) => ({
      seq: b.seq,
      over: b.over,
      ballInOver: b.ballInOver,
      runs: b.runs,
      batRuns: b.batRuns,
      extraRuns: b.extraRuns,
      scoreRuns: b.score.runs,
      scoreWickets: b.score.wickets,
      scoreOvers: b.score.overs,
      legalBalls: b.score.legalBalls,
      runRate: b.score.runRate,
    })),
  };
}

function derivedNumbers(state: MatchState): Array<number | string | null> {
  const overs = oversString(state.legalBalls);
  const runRate = calcRunRate(state.runs, state.legalBalls);
  const ballsLeft = Math.max(0, TOTAL_BALLS_PER_INNINGS - state.legalBalls);
  const runsNeeded = state.target !== null ? Math.max(0, state.target - state.runs) : null;
  const requiredRate = runsNeeded !== null && ballsLeft > 0 ? calcRunRate(runsNeeded, ballsLeft) : null;
  const window = predictionWindow(state);
  return [
    overs,
    runRate,
    ballsLeft,
    runsNeeded,
    requiredRate,
    window.open ? (window.innings ?? 0) : null,
    window.open && window.over !== null ? window.over + 1 : null,
    Math.floor(state.legalBalls / BALLS_PER_OVER) + 1,
    0,
  ];
}

/** Final gate: every numeric token in the answer must be present in stored facts or a derived value. */
function finalize(built: BuiltAnswer, facts: AskFacts): string {
  const allowed = numberSetFromValues([
    groundingContext(facts),
    derivedNumbers(facts.state),
    built.extraNumbers ?? [],
  ]);
  if (isGroundedText(built.text, allowed, { maxLength: 800, allowNewlines: true })) {
    return built.text.trim();
  }
  console.warn('[ask] blocked an answer that failed the numeric grounding guardrail');
  return CANONICAL_REFUSAL;
}

// ── Deterministic renderers (facts only, no LLM) ─────────────────────────

function buildCurrentScore(state: MatchState): BuiltAnswer {
  const overs = oversString(state.legalBalls);
  const rr = calcRunRate(state.runs, state.legalBalls);
  let text = `${state.battingTeam} are ${state.runs}/${state.wickets} after ${overs} overs against ${state.bowlingTeam} (run rate ${rr}).`;
  if (state.innings === 2 && state.target !== null) {
    const need = Math.max(0, state.target - state.runs);
    const ballsLeft = Math.max(0, TOTAL_BALLS_PER_INNINGS - state.legalBalls);
    text += ` Chasing ${state.target}, they need ${need} more runs from ${ballsLeft} balls.`;
  }
  if (state.legalBalls === 0) {
    text = `${state.battingTeam} are ${state.runs}/${state.wickets} and are yet to face a legal ball against ${state.bowlingTeam}.`;
  }
  text += ` ${state.striker} and ${state.nonStriker} are at the crease; ${state.bowler} is bowling.`;
  return { text };
}

function buildRunRate(state: MatchState): BuiltAnswer {
  if (state.legalBalls === 0) {
    return { text: 'No legal ball has been bowled yet, so the run rate is 0.' };
  }
  const overs = oversString(state.legalBalls);
  const rr = calcRunRate(state.runs, state.legalBalls);
  let text = `${state.battingTeam}'s current run rate is ${rr} after ${overs} overs.`;
  if (state.innings === 2 && state.target !== null) {
    const need = Math.max(0, state.target - state.runs);
    const ballsLeft = Math.max(0, TOTAL_BALLS_PER_INNINGS - state.legalBalls);
    if (ballsLeft > 0) {
      text += ` They need ${need} runs from ${ballsLeft} balls, a required run rate of ${calcRunRate(need, ballsLeft)}.`;
    }
  }
  return { text };
}

function buildTarget(state: MatchState): BuiltAnswer {
  if (state.innings === 2 && state.target !== null) {
    const need = Math.max(0, state.target - state.runs);
    const ballsLeft = Math.max(0, TOTAL_BALLS_PER_INNINGS - state.legalBalls);
    const req = ballsLeft > 0 ? calcRunRate(need, ballsLeft) : 0;
    return {
      text: `${state.firstInnings?.team ?? state.bowlingTeam} set a target of ${state.target}. ${state.battingTeam} need ${need} runs from ${ballsLeft} balls (required run rate ${req}).`,
    };
  }
  return {
    text: `${state.battingTeam} are batting first at ${state.runs}/${state.wickets} after ${oversString(state.legalBalls)} overs. A target will be set once the first innings ends.`,
  };
}

function buildTopScorer(state: MatchState): BuiltAnswer {
  const batters = Object.entries(state.batters)
    .map(([name, stats]) => ({ name, ...stats }))
    .sort(
      (a, b) =>
        b.runs - a.runs || b.sixes - a.sixes || b.fours - a.fours || a.balls - b.balls || a.name.localeCompare(b.name),
    );
  const top = batters[0];
  if (!top || top.runs === 0) {
    return { text: `No batter has scored a run yet for ${state.battingTeam} in this innings.` };
  }
  return {
    text: `${top.name} is the top scorer for ${state.battingTeam} with ${top.runs} runs off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes).`,
  };
}

function buildMostWickets(state: MatchState): BuiltAnswer {
  const bowlers = Object.entries(state.bowlerStats)
    .map(([name, stats]) => ({ name, ...stats }))
    .sort((a, b) => b.wickets - a.wickets || a.runs - b.runs || a.balls - b.balls || a.name.localeCompare(b.name));
  const top = bowlers[0];
  if (!top || top.wickets === 0) {
    return { text: `No bowler has taken a wicket yet for ${state.bowlingTeam} in this innings.` };
  }
  return {
    text: `${top.name} has the most wickets for ${state.bowlingTeam}: ${top.wickets} wicket(s) for ${top.runs} run(s) from ${top.balls} legal ball(s).`,
  };
}

function findBatter(state: MatchState, name: string): string | null {
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  const match = Object.keys(state.batters).find((key) => key.toLowerCase() === needle);
  if (match) return match;
  const partial = Object.keys(state.batters).find((key) => key.toLowerCase().includes(needle));
  return partial ?? null;
}

function findBowler(state: MatchState, name: string): string | null {
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  const match = Object.keys(state.bowlerStats).find((key) => key.toLowerCase() === needle);
  if (match) return match;
  const partial = Object.keys(state.bowlerStats).find((key) => key.toLowerCase().includes(needle));
  return partial ?? null;
}

function buildBatterStats(state: MatchState, name: string): BuiltAnswer | null {
  const key = findBatter(state, name);
  if (!key) return null;
  const stats = state.batters[key];
  const batting = key === state.striker || key === state.nonStriker || stats.balls > 0 || stats.out;
  if (!batting) {
    return { text: `${key} has not batted yet in this innings.` };
  }
  let status = 'is not out';
  if (stats.out) status = 'is out';
  else if (key === state.striker) status = 'is on strike';
  else if (key === state.nonStriker) status = "is at the non-striker's end";
  return {
    text: `${key} has ${stats.runs} runs off ${stats.balls} balls (${stats.fours} fours, ${stats.sixes} sixes) and ${status}.`,
  };
}

function buildBowlerStats(state: MatchState, name: string): BuiltAnswer | null {
  const key = findBowler(state, name);
  if (!key) return null;
  const stats = state.bowlerStats[key];
  let text = `${key} has ${stats.wickets} wicket(s) for ${stats.runs} run(s) from ${stats.balls} legal ball(s).`;
  const extra: number[] = [];
  if (stats.balls >= BALLS_PER_OVER) {
    const economy = calcRunRate(stats.runs, stats.balls);
    extra.push(economy);
    text += ` Economy: ${economy} runs per over.`;
  }
  return { text, extraNumbers: extra };
}

function buildPredictionWindow(state: MatchState): BuiltAnswer {
  const window = predictionWindow(state);
  if (!window.open || window.innings === null || window.over === null) {
    return { text: 'Predictions are locked for the rest of this innings.' };
  }
  return {
    text: `Predictions are open for innings ${window.innings}, over ${window.over + 1} (over index ${window.over}). Pick the runs bucket: 0-5, 6-10 or 11+.`,
    extraNumbers: [0, 5, 6, 10, 11, window.innings, window.over, window.over + 1],
  };
}

function buildLeaderboard(leaderboard: LeaderboardEntry[]): BuiltAnswer {
  if (leaderboard.length === 0) {
    return { text: 'No prediction points have been scored yet, so the leaderboard is empty.' };
  }
  const top = leaderboard.slice(0, 3);
  const parts = top.map(
    (entry) =>
      `${entry.rank}. ${entry.name} — ${entry.points} pts (${entry.exact} exact, ${entry.near} near, ${entry.scored} scored)`,
  );
  return { text: `Top fans: ${parts.join('; ')}.` };
}

function buildInningsSummary(facts: AskFacts): BuiltAnswer {
  const latest = facts.summaries[0];
  if (latest && latest.summary) {
    const highlights = latest.highlights.join('; ');
    return {
      text: `Innings ${latest.innings} summary: ${latest.summary} Highlights: ${highlights}`,
    };
  }
  const s = facts.state;
  if (s.innings === 2 && s.firstInnings) {
    const fi = s.firstInnings;
    return {
      text: `Innings 1: ${fi.team} scored ${fi.runs}/${fi.wickets} in ${oversString(fi.legalBalls)} overs. No written innings summary is ready yet — it appears when an innings ends.`,
    };
  }
  return {
    text: `No innings summary is available yet — a summary is generated when an innings ends. Current score: ${s.battingTeam} ${s.runs}/${s.wickets} after ${oversString(s.legalBalls)} overs.`,
  };
}

async function buildOverRuns(facts: AskFacts, overParam: string, inningsParam?: string): Promise<BuiltAnswer> {
  const over = Number(overParam);
  if (!Number.isInteger(over) || over < 0 || over >= OVERS_PER_INNINGS) {
    return { text: CANONICAL_REFUSAL };
  }
  let innings: 1 | 2 = facts.state.innings;
  if (inningsParam === '1' || inningsParam === '2') innings = Number(inningsParam) as 1 | 2;

  const result = await query<{ total: number; deliveries: number }>(
    `SELECT COALESCE(SUM(runs), 0)::int AS total, COUNT(*)::int AS deliveries
     FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4`,
    [facts.matchId, facts.cycle, innings, over],
  );
  const total = Number(result.rows[0]?.total ?? 0);
  const deliveries = Number(result.rows[0]?.deliveries ?? 0);
  if (deliveries === 0) {
    return {
      text: `No deliveries have been bowled in over ${over + 1} of innings ${innings} yet in this cycle.`,
      extraNumbers: [over, over + 1, innings],
    };
  }
  return {
    text: `Over ${over + 1} of innings ${innings} went for ${total} run(s) across ${deliveries} deliveries.`,
    extraNumbers: [over, over + 1, innings, total, deliveries],
  };
}

function buildRecentBalls(facts: AskFacts, n: number): BuiltAnswer {
  const count = Math.min(6, Math.max(1, Number.isFinite(n) ? Math.floor(n) : 3));
  const balls = facts.recentBalls.slice(-count);
  if (balls.length === 0) {
    return { text: 'No balls have been bowled yet in this cycle.' };
  }
  const tokens = balls.map((ball) => {
    if (ball.isWicket) return 'W';
    if (ball.extraType === 'wide') return `${ball.runs}wd`;
    if (ball.extraType === 'noball') return `${ball.runs}nb`;
    if (ball.extraType === 'bye') return `${ball.runs}b`;
    if (ball.extraType === 'legbye') return `${ball.runs}lb`;
    return String(ball.runs);
  });
  const last = balls[balls.length - 1];
  return {
    text: `Last ${balls.length} delivery(s), up to over ${last.over + 1}: ${tokens.join(', ')}. Latest: ${last.batter} on strike against ${last.bowler}.`,
    extraNumbers: [balls.length, count],
  };
}

async function buildLastWicket(facts: AskFacts): Promise<BuiltAnswer> {
  const result = await query<{
    batter: string | null;
    bowler: string | null;
    wicket_type: string | null;
    score_runs: number;
    score_wickets: number;
    over: number;
  }>(
    `SELECT batter, bowler, wicket_type, score_runs, score_wickets, over
     FROM balls
     WHERE match_id = $1 AND cycle = $2 AND is_wicket = true
     ORDER BY seq DESC LIMIT 1`,
    [facts.matchId, facts.cycle],
  );
  const row = result.rows[0];
  if (!row) return { text: 'No wicket has fallen yet in this cycle.' };
  return {
    text: `Last wicket: ${row.batter ?? 'batter'} (${row.wicket_type ?? 'out'}) off ${row.bowler ?? 'bowler'} in over ${row.over + 1} — score ${row.score_runs}/${row.score_wickets}.`,
    extraNumbers: [row.score_runs, row.score_wickets, row.over, row.over + 1],
  };
}

// ── Routing ──────────────────────────────────────────────────────────────

function detectDeterministicRoute(question: string, state: MatchState): Route | null {
  const q = question.toLowerCase().replace(/\s+/g, ' ').trim();

  if (/^(hi|hello|hey|namaste|hola)\b/.test(q) || /\b(what can (you|u) (answer|do)|how do (you|u) work|help)\b/.test(q)) {
    return { intent: 'help', params: {} };
  }

  if (/\bpredict(ion|ions)?\b|\b(next|which|what) over\b.*\b(open|locked|predict)/.test(q) || /\bprediction window\b/.test(q) || /\bcan i predict\b/.test(q)) {
    return { intent: 'prediction_window', params: {} };
  }

  if (
    /\bleaderboard\b|\btop fans?\b|\bfan rankings?\b|\bpoints table\b|\bmost (prediction )?points\b/.test(q) ||
    /\bwho('s| is) (on top|leading) (of )?(the )?(leaderboard|fans?)\b/.test(q)
  ) {
    return { intent: 'leaderboard_top', params: {} };
  }

  if (/\b(innings summary|summary|highlights?)\b/.test(q) || /\bhow did .{0,40}\b(bat|batting|innings)\b/.test(q)) {
    return { intent: 'innings_summary', params: {} };
  }

  if (/\b(run ?rate|rpo|scoring rate|required rate|required run rate)\b/.test(q)) {
    return { intent: 'run_rate', params: {} };
  }

  if (/\b(target|chase|chasing|to win|need(?:ed)? to (?:score|get|win)|runs? (?:needed|required)|equation)\b/.test(q)) {
    return { intent: 'target', params: {} };
  }

  if (/\b(last|latest|recent)\s+wicket\b|\bwho (got|took) (the last|a) wicket\b/.test(q)) {
    return { intent: 'last_wicket', params: {} };
  }

  const overMatch = /\bover\s*(\d{1,2})\b/.exec(q) ?? /\b(\d{1,2})(?:st|nd|rd|th)\s+over\b/.exec(q);
  if (overMatch && /\b(runs?|score[ds]?|went|conceded|how many|total)\b/.test(q)) {
    const displayOver = Number(overMatch[1]);
    if (displayOver >= 1 && displayOver <= OVERS_PER_INNINGS) {
      const params: Record<string, string> = { over: String(displayOver - 1) };
      if (/\b(first|1st)\s+innings\b/.test(q)) params.innings = '1';
      else if (/\b(second|2nd)\s+innings\b/.test(q)) params.innings = '2';
      return { intent: 'over_runs', params };
    }
    return { intent: 'dispatch_refusal', params: {} };
  }

  if (/\b(recent|last)\s+(\d+\s+)?(balls?|deliveries)\b|\blast few balls\b|\brecent deliveries\b|\bwhat happened (in|during) the last\b/.test(q)) {
    const nMatch = /\blast\s+(\d+)\s+(?:balls?|deliveries)/.exec(q);
    const n = nMatch ? Number(nMatch[1]) : 3;
    return { intent: 'recent_balls', params: { n: String(n) } };
  }

  if (/\b(most wickets|top bowler|best bowler|leading wicket|who (took|has|takes) the most wickets)\b/.test(q)) {
    return { intent: 'most_wickets', params: {} };
  }

  if (/\b(top ?scorer|highest scorer|top batter|best batter|most runs|leading run|who scored the most|who has the most runs)\b/.test(q)) {
    return { intent: 'top_scorer', params: {} };
  }

  // Any player explicitly named in the question -> batter/bowler stats (checked before generic score).
  const mentions = [...Object.keys(state.batters), ...Object.keys(state.bowlerStats)];
  const mentioned = mentions
    .filter((name) => q.includes(name.toLowerCase()))
    .sort((a, b) => b.length - a.length)[0];
  if (mentioned) {
    if (mentioned in state.batters) {
      return { intent: 'batter_stats', params: { name: mentioned } };
    }
    return { intent: 'bowler_stats', params: { name: mentioned } };
  }

  if (
    /\b(score|scorecard|match situation|what(?:'s| is) the (?:score|status)|how many runs|who(?:'s| is) batting|who is on strike|striker|current status)\b/.test(q)
  ) {
    return { intent: 'current_score', params: {} };
  }

  return null;
}

async function render(route: Route, facts: AskFacts): Promise<BuiltAnswer | null> {
  const state = facts.state;
  switch (route.intent) {
    case 'help':
      return { text: `I answer only from this match's stored data. ${HELPFUL_HINT}` };
    case 'prediction_window':
      return buildPredictionWindow(state);
    case 'leaderboard_top':
      return buildLeaderboard(facts.leaderboard);
    case 'innings_summary':
      return buildInningsSummary(facts);
    case 'run_rate':
      return buildRunRate(state);
    case 'target':
      return buildTarget(state);
    case 'current_score':
      return buildCurrentScore(state);
    case 'top_scorer':
      return buildTopScorer(state);
    case 'most_wickets':
      return buildMostWickets(state);
    case 'batter_stats': {
      const name = route.params.name ?? route.params.batter ?? '';
      const answer = buildBatterStats(state, name);
      if (answer) return answer;
      const bowlerAnswer = buildBowlerStats(state, name);
      return bowlerAnswer ?? null;
    }
    case 'bowler_stats': {
      const name = route.params.name ?? route.params.bowler ?? '';
      return buildBowlerStats(state, name) ?? buildBatterStats(state, name);
    }
    case 'over_runs': {
      if (route.params.over === undefined) return null;
      return buildOverRuns(facts, route.params.over, route.params.innings);
    }
    case 'recent_balls':
      return buildRecentBalls(facts, Number(route.params.n ?? 3));
    case 'last_wicket':
      return buildLastWicket(facts);
    default:
      return null;
  }
}

async function classifyWithLlm(question: string): Promise<Route | null> {
  const provider = getLlmProvider();
  if (provider.kind !== 'plan2api') return null;
  const result = await provider.classifyAsk({ question, intents: [...ALLOWED_INTENTS] });
  if (!result || !result.answerable) return null;
  if (!(ALLOWED_INTENTS as readonly string[]).includes(result.intent) || result.intent === 'unsupported') {
    return null;
  }
  return { intent: result.intent as AskIntent, params: { ...(result.params ?? {}) } };
}

/**
 * Grounded "Ask the match":
 *  - deterministic fast path for common questions (< 50 ms, no LLM);
 *  - otherwise the LLM only classifies the question into a whitelisted intent;
 *  - the answer text is always rendered from stored facts (state / balls / summaries / leaderboard)
 *    and passes a numeric grounding guardrail before being returned;
 *  - anything outside stored match data gets a canonical refusal.
 */
export async function askMatch(matchId: string, question: string): Promise<string> {
  const trimmed = question.trim();
  if (!trimmed || trimmed.length > ASK_MAX_LENGTH) {
    throw new ApiError(400, 'VALIDATION_ERROR', `Question must be 1-${ASK_MAX_LENGTH} characters.`);
  }

  const facts = await loadFacts(matchId);

  let route = detectDeterministicRoute(trimmed, facts.state);
  if (route?.intent === 'dispatch_refusal') {
    return CANONICAL_REFUSAL;
  }
  if (!route) {
    route = await classifyWithLlm(trimmed);
  }
  if (!route) return CANONICAL_REFUSAL;

  const built = await render(route, facts);
  if (!built) return CANONICAL_REFUSAL;
  return finalize(built, facts);
}
