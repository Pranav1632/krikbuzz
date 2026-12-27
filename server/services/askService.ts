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
import { getMandatoryLlmProvider } from '../llm/provider';
import { isGroundedText, numberSetFromValues } from '../llm/validators';
import type { WireBall } from './ballMapper';
import { getLastBalls, getMatchRow } from './matchService';
import type { LeaderboardEntry } from './predictionService';
import { getLeaderboardTop } from './predictionService';
import { listSummaries, type SummaryDTO } from './summaryService';

export const ASK_MAX_LENGTH = 300;
const MAX_PARALLEL_TOOLS = 4;

export const CANONICAL_REFUSAL =
  "I can only answer from the stored data for this match — the live score, player stats, overs, predictions and results. I can't answer that.";

const HELPFUL_HINT =
  'Ask about the live score, run rate, target, top scorer, most wickets, recent balls, an over, player/team comparisons, multi-part questions, innings summary, prediction window or the fan leaderboard.';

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
  'compare_players',
  'compare_teams',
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

export interface AskToolTrace {
  tool: string;
  ms: number;
  ok: boolean;
}

export interface AskResult {
  answer: string;
  tools: AskToolTrace[];
  mode: 'single' | 'parallel' | 'compare' | 'llm' | 'refusal';
  latencyMs: number;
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
  const firstRr = state.firstInnings ? calcRunRate(state.firstInnings.runs, state.firstInnings.legalBalls) : null;
  const firstOvers = state.firstInnings ? oversString(state.firstInnings.legalBalls) : null;
  return [
    overs,
    runRate,
    ballsLeft,
    runsNeeded,
    requiredRate,
    firstRr,
    firstOvers,
    window.open ? (window.innings ?? 0) : null,
    window.open && window.over !== null ? window.over + 1 : null,
    Math.floor(state.legalBalls / BALLS_PER_OVER) + 1,
    0,
  ];
}

function strikeRateOf(runs: number, balls: number): number {
  if (balls <= 0) return 0;
  return Math.round((runs / balls) * 1000) / 10;
}

/** Final gate: every numeric token in the answer must be present in stored facts or derived values. */
function finalize(built: BuiltAnswer, facts: AskFacts): string {
  const allowed = numberSetFromValues([
    groundingContext(facts),
    derivedNumbers(facts.state),
    built.extraNumbers ?? [],
  ]);
  if (isGroundedText(built.text, allowed, { maxLength: 1100, allowNewlines: true })) {
    return built.text.trim();
  }
  console.warn('[ask] blocked an answer that failed the numeric grounding guardrail');
  return CANONICAL_REFUSAL;
}

// ── Grounded tools (read-only) ───────────────────────────────────────────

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

function sortedBatters(state: MatchState) {
  return Object.entries(state.batters)
    .map(([name, stats]) => ({ name, ...stats }))
    .sort(
      (a, b) =>
        b.runs - a.runs || b.sixes - a.sixes || b.fours - a.fours || a.balls - b.balls || a.name.localeCompare(b.name),
    );
}

function sortedBowlers(state: MatchState) {
  return Object.entries(state.bowlerStats)
    .map(([name, stats]) => ({ name, ...stats }))
    .sort((a, b) => b.wickets - a.wickets || a.runs - b.runs || a.balls - b.balls || a.name.localeCompare(b.name));
}

function buildTopScorer(state: MatchState): BuiltAnswer {
  const top = sortedBatters(state)[0];
  if (!top || top.runs === 0) {
    return { text: `No batter has scored a run yet for ${state.battingTeam} in this innings.` };
  }
  return {
    text: `${top.name} is the top scorer for ${state.battingTeam} with ${top.runs} runs off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes).`,
  };
}

function buildMostWickets(state: MatchState): BuiltAnswer {
  const top = sortedBowlers(state)[0];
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
  return Object.keys(state.batters).find((key) => key.toLowerCase().includes(needle)) ?? null;
}

function findBowler(state: MatchState, name: string): string | null {
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  const match = Object.keys(state.bowlerStats).find((key) => key.toLowerCase() === needle);
  if (match) return match;
  return Object.keys(state.bowlerStats).find((key) => key.toLowerCase().includes(needle)) ?? null;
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

function formatBatterLine(name: string, state: MatchState): { line: string; sr: number; runs: number; balls: number } {
  const b = state.batters[name];
  const sr = strikeRateOf(b.runs, b.balls);
  const status = b.out ? 'out' : name === state.striker ? 'on strike' : name === state.nonStriker ? 'not out' : 'dnb';
  return {
    line: `${name}: ${b.runs} (${b.balls}b, SR ${sr}, ${b.fours}x4, ${b.sixes}x6, ${status})`,
    sr,
    runs: b.runs,
    balls: b.balls,
  };
}

function formatBowlerLine(name: string, state: MatchState): { line: string; econ: number; wickets: number } {
  const bw = state.bowlerStats[name];
  const econ = bw.balls > 0 ? calcRunRate(bw.runs, bw.balls) : 0;
  return {
    line: `${name}: ${bw.wickets}/${bw.runs} (${bw.balls}b, Econ ${econ})`,
    econ,
    wickets: bw.wickets,
  };
}

function buildComparePlayers(state: MatchState, nameA?: string, nameB?: string): BuiltAnswer {
  const extra: Array<number | string> = [];
  const batA = nameA ? findBatter(state, nameA) : null;
  const batB = nameB ? findBatter(state, nameB) : null;
  const bowlA = nameA ? findBowler(state, nameA) : null;
  const bowlB = nameB ? findBowler(state, nameB) : null;

  // Two explicit batters
  if (batA && batB && batA !== batB) {
    const a = formatBatterLine(batA, state);
    const b = formatBatterLine(batB, state);
    extra.push(a.sr, b.sr);
    const diff = Math.abs(a.runs - b.runs);
    extra.push(diff);
    const edge =
      a.runs === b.runs
        ? 'Both are tied on runs.'
        : `${a.runs > b.runs ? batA : batB} leads by ${diff} run(s).`;
    return { text: `Player comparison:\n• ${a.line}\n• ${b.line}\n${edge}`, extraNumbers: extra };
  }

  // Two explicit bowlers
  if (bowlA && bowlB && bowlA !== bowlB) {
    const a = formatBowlerLine(bowlA, state);
    const b = formatBowlerLine(bowlB, state);
    extra.push(a.econ, b.econ);
    const edge =
      a.wickets === b.wickets
        ? `Both have ${a.wickets} wicket(s).`
        : `${a.wickets > b.wickets ? bowlA : bowlB} leads on wickets.`;
    return { text: `Bowler comparison:\n• ${a.line}\n• ${b.line}\n${edge}`, extraNumbers: extra };
  }

  // Batter vs bowler matchup
  if (batA && bowlB) {
    const a = formatBatterLine(batA, state);
    const b = formatBowlerLine(bowlB, state);
    extra.push(a.sr, b.econ);
    return { text: `Batter vs Bowler:\n• ${a.line}\n• ${b.line}`, extraNumbers: extra };
  }
  if (bowlA && batB) {
    const a = formatBatterLine(batB, state);
    const b = formatBowlerLine(bowlA, state);
    extra.push(a.sr, b.econ);
    return { text: `Batter vs Bowler:\n• ${a.line}\n• ${b.line}`, extraNumbers: extra };
  }

  // Auto-compare top 2 batters (or top 2 bowlers if asked about bowlers)
  const batters = sortedBatters(state).filter((b) => b.balls > 0 || b.runs > 0);
  if (batters.length >= 2) {
    const a = formatBatterLine(batters[0].name, state);
    const b = formatBatterLine(batters[1].name, state);
    const diff = batters[0].runs - batters[1].runs;
    extra.push(a.sr, b.sr, diff);
    return {
      text: `Top 2 batters comparison (${state.battingTeam}):\n• ${a.line}\n• ${b.line}\n${batters[0].name} leads by ${diff} run(s).`,
      extraNumbers: extra,
    };
  }
  if (batters.length === 1) {
    const a = formatBatterLine(batters[0].name, state);
    extra.push(a.sr);
    return { text: `Only one batter has stats so far:\n• ${a.line}`, extraNumbers: extra };
  }
  return { text: `Not enough player stats recorded yet in this innings to compare.` };
}

function buildCompareBowlers(state: MatchState): BuiltAnswer {
  const bowlers = sortedBowlers(state).filter((b) => b.balls > 0);
  if (bowlers.length < 2) {
    return { text: `Not enough bowlers have bowled in this innings yet to compare.` };
  }
  const a = formatBowlerLine(bowlers[0].name, state);
  const b = formatBowlerLine(bowlers[1].name, state);
  return {
    text: `Top 2 bowlers comparison (${state.bowlingTeam}):\n• ${a.line}\n• ${b.line}`,
    extraNumbers: [a.econ, b.econ],
  };
}

function buildCompareTeams(state: MatchState): BuiltAnswer {
  const curOvers = oversString(state.legalBalls);
  const curRr = calcRunRate(state.runs, state.legalBalls);
  if (state.innings === 2 && state.firstInnings) {
    const fi = state.firstInnings;
    const fiOvers = oversString(fi.legalBalls);
    const fiRr = calcRunRate(fi.runs, fi.legalBalls);
    const need = state.target !== null ? Math.max(0, state.target - state.runs) : 0;
    const ballsLeft = Math.max(0, TOTAL_BALLS_PER_INNINGS - state.legalBalls);
    const req = ballsLeft > 0 ? calcRunRate(need, ballsLeft) : 0;
    return {
      text: `Innings comparison:\n• ${fi.team} (Innings 1): ${fi.runs}/${fi.wickets} in ${fiOvers} ov (RR ${fiRr})\n• ${state.battingTeam} (Innings 2): ${state.runs}/${state.wickets} in ${curOvers} ov (RR ${curRr})\nTarget ${state.target ?? fi.runs + 1} · need ${need} off ${ballsLeft} balls (RRR ${req}).`,
      extraNumbers: [fiRr, curRr, need, ballsLeft, req, fi.runs + 1],
    };
  }
  const ts = state.teamStats;
  return {
    text: `${state.battingTeam} are batting first: ${state.runs}/${state.wickets} in ${curOvers} ov (RR ${curRr}, ${ts.fours}x4, ${ts.sixes}x6, ${ts.extras} extras). ${state.bowlingTeam} will bat in innings 2.`,
    extraNumbers: [curRr, ts.fours, ts.sixes, ts.extras],
  };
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

// ── Parallel Multi-Tool Planner ──────────────────────────────────────────

function findMentionedPlayers(q: string, state: MatchState): string[] {
  const all = [...new Set([...Object.keys(state.batters), ...Object.keys(state.bowlerStats)])];
  const matched = all
    .map((name) => ({ name, idx: q.indexOf(name.toLowerCase()) }))
    .filter((entry) => entry.idx !== -1)
    .sort((a, b) => a.idx - b.idx);
  // Dedupe overlapping names (keep longer match at same spot)
  const out: string[] = [];
  for (const item of matched) {
    if (!out.some((existing) => existing.toLowerCase().includes(item.name.toLowerCase()))) {
      out.push(item.name);
    }
  }
  return out;
}

function planParallelTools(question: string, state: MatchState): Route[] {
  const q = question.toLowerCase().replace(/\s+/g, ' ').trim();
  const routes: Route[] = [];
  const seen = new Set<string>();
  const push = (intent: AskIntent, params: Record<string, string> = {}) => {
    const key = `${intent}:${JSON.stringify(params)}`;
    if (seen.has(key) || routes.length >= MAX_PARALLEL_TOOLS) return;
    seen.add(key);
    routes.push({ intent, params });
  };

  // Help greeting (short-circuit)
  if (/^(hi|hello|hey|namaste|hola)\b/.test(q) || /\b(what can (you|u) (answer|do)|how do (you|u) work|help)\b/.test(q)) {
    return [{ intent: 'help', params: {} }];
  }

  // Invalid over refusal guard
  const overChecks = [...q.matchAll(/\bover\s*(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s+over\b/g)];
  if (overChecks.length > 0 && /\b(runs?|score[ds]?|went|conceded|how many|total|compare)\b/.test(q)) {
    for (const m of overChecks) {
      const displayOver = Number(m[1] ?? m[2]);
      if (displayOver >= 1 && displayOver <= OVERS_PER_INNINGS) {
        const params: Record<string, string> = { over: String(displayOver - 1) };
        if (/\b(first|1st)\s+innings\b/.test(q)) params.innings = '1';
        else if (/\b(second|2nd)\s+innings\b/.test(q)) params.innings = '2';
        push('over_runs', params);
      } else {
        return [{ intent: 'dispatch_refusal', params: {} }];
      }
    }
  }

  const mentionedPlayers = findMentionedPlayers(q, state);
  const wantsCompare = /\b(compare|comparison|versus|vs\.?|head[- ]to[- ]head|who(?:'s| is) better|difference between)\b/.test(q);

  if (wantsCompare) {
    if (/\b(team|teams|innings|both innings|batting first|side|sides)\b/.test(q) && mentionedPlayers.length === 0) {
      push('compare_teams');
    } else if (mentionedPlayers.length >= 2) {
      push('compare_players', { a: mentionedPlayers[0], b: mentionedPlayers[1] });
    } else if (/\bbowler|bowlers|bowling\b/.test(q)) {
      push('compare_players', { kind: 'bowlers' });
    } else if (/\bbatter|batters|batsm[ae]n|players?|batting|top\b/.test(q) || mentionedPlayers.length === 1) {
      push('compare_players', mentionedPlayers[0] ? { a: mentionedPlayers[0] } : {});
    } else {
      push('compare_teams');
    }
  }

  if (/\bpredict(ion|ions)?\b|\b(next|which|what) over\b.*\b(open|locked|predict)/.test(q) || /\bprediction window\b/.test(q) || /\bcan i predict\b/.test(q)) {
    push('prediction_window');
  }
  if (
    /\bleaderboard\b|\btop fans?\b|\bfan rankings?\b|\bpoints table\b|\bmost (prediction )?points\b/.test(q) ||
    /\bwho('s| is) (on top|leading) (of )?(the )?(leaderboard|fans?)\b/.test(q)
  ) {
    push('leaderboard_top');
  }
  if (/\b(innings summary|summary|highlights?)\b/.test(q) || /\bhow did .{0,40}\b(bat|batting|innings)\b/.test(q)) {
    push('innings_summary');
  }
  if (/\b(run ?rate|rpo|scoring rate|required rate|required run rate)\b/.test(q)) {
    push('run_rate');
  }
  if (/\b(target|chase|chasing|to win|need(?:ed)? to (?:score|get|win)|runs? (?:needed|required)|equation)\b/.test(q)) {
    push('target');
  }
  if (/\b(last|latest|recent)\s+wicket\b|\bwho (got|took) (the last|a) wicket\b/.test(q)) {
    push('last_wicket');
  }
  if (/\b(recent|last)\s+(\d+\s+)?(balls?|deliveries)\b|\blast few balls\b|\brecent deliveries\b|\bwhat happened (in|during) the last\b/.test(q)) {
    const nMatch = /\blast\s+(\d+)\s+(?:balls?|deliveries)/.exec(q);
    const n = nMatch ? Number(nMatch[1]) : 3;
    push('recent_balls', { n: String(n) });
  }
  if (/\b(most wickets|top bowler|best bowler|leading wicket|who (took|has|takes) the most wickets)\b/.test(q)) {
    push('most_wickets');
  }
  if (/\b(top ?scorer|highest scorer|top batter|best batter|most runs|leading run|who scored the most|who has the most runs)\b/.test(q)) {
    push('top_scorer');
  }

  // Named player stats (when not already handled by compare_players)
  if (!wantsCompare && mentionedPlayers.length > 0) {
    for (const name of mentionedPlayers.slice(0, 2)) {
      if (name in state.batters) push('batter_stats', { name });
      else push('bowler_stats', { name });
    }
  }

  // Score check (include on compound questions too, or alone when no specific player/over was asked)
  if (
    /\b(score|scorecard|match situation|what(?:'s| is) the (?:score|status)|how many runs|who(?:'s| is) batting|who is on strike|striker|current status)\b/.test(q) &&
    !(routes.length > 0 && routes.every((r) => r.intent === 'over_runs')) &&
    !(routes.length > 0 && /\bhow many runs in over\b/.test(q))
  ) {
    push('current_score');
  }

  return routes;
}

async function runTool(route: Route, facts: AskFacts): Promise<{ built: BuiltAnswer | null; trace: AskToolTrace }> {
  const started = Date.now();
  const state = facts.state;
  let built: BuiltAnswer | null = null;
  try {
    switch (route.intent) {
      case 'help':
        built = { text: `I answer only from this match's stored data. ${HELPFUL_HINT}` };
        break;
      case 'prediction_window':
        built = buildPredictionWindow(state);
        break;
      case 'leaderboard_top':
        built = buildLeaderboard(facts.leaderboard);
        break;
      case 'innings_summary':
        built = buildInningsSummary(facts);
        break;
      case 'run_rate':
        built = buildRunRate(state);
        break;
      case 'target':
        built = buildTarget(state);
        break;
      case 'current_score':
        built = buildCurrentScore(state);
        break;
      case 'top_scorer':
        built = buildTopScorer(state);
        break;
      case 'most_wickets':
        built = buildMostWickets(state);
        break;
      case 'compare_players':
        built =
          route.params.kind === 'bowlers'
            ? buildCompareBowlers(state)
            : buildComparePlayers(state, route.params.a, route.params.b);
        break;
      case 'compare_teams':
        built = buildCompareTeams(state);
        break;
      case 'batter_stats': {
        const name = route.params.name ?? route.params.batter ?? '';
        built = buildBatterStats(state, name) ?? buildBowlerStats(state, name);
        break;
      }
      case 'bowler_stats': {
        const name = route.params.name ?? route.params.bowler ?? '';
        built = buildBowlerStats(state, name) ?? buildBatterStats(state, name);
        break;
      }
      case 'over_runs':
        if (route.params.over !== undefined) {
          built = await buildOverRuns(facts, route.params.over, route.params.innings);
        }
        break;
      case 'recent_balls':
        built = buildRecentBalls(facts, Number(route.params.n ?? 3));
        break;
      case 'last_wicket':
        built = await buildLastWicket(facts);
        break;
      default:
        built = null;
    }
  } catch {
    built = null;
  }
  return {
    built,
    trace: {
      tool: route.intent,
      ms: Date.now() - started,
      ok: built !== null,
    },
  };
}

async function classifyWithLlm(question: string): Promise<Route | null> {
  const provider = getMandatoryLlmProvider();
  if (provider.kind !== 'plan2api') return null;
  const result = await provider.classifyAsk({ question, intents: [...ALLOWED_INTENTS] });
  if (!result || !result.answerable) return null;
  if (!(ALLOWED_INTENTS as readonly string[]).includes(result.intent) || result.intent === 'unsupported') {
    return null;
  }
  return { intent: result.intent as AskIntent, params: { ...(result.params ?? {}) } };
}

/**
 * Rich grounded Ask engine with parallel tool-calling & player/team comparison:
 *  - fast deterministic multi-tool planner (< 1 ms, no LLM needed for common/compound/compare queries)
 *  - parallel execution via Promise.all across up to 4 read-only match tools
 *  - LLM intent fallback only when deterministic routing finds zero tools
 *  - strict final numeric grounding guardrail (zero invented stats)
 */
export async function askMatchDetailed(matchId: string, question: string): Promise<AskResult> {
  const started = Date.now();
  const trimmed = question.trim();
  if (!trimmed || trimmed.length > ASK_MAX_LENGTH) {
    throw new ApiError(400, 'VALIDATION_ERROR', `Question must be 1-${ASK_MAX_LENGTH} characters.`);
  }

  const facts = await loadFacts(matchId);
  let routes = planParallelTools(trimmed, facts.state);
  let usedLlm = false;

  if (routes.length === 1 && routes[0].intent === 'dispatch_refusal') {
    return {
      answer: CANONICAL_REFUSAL,
      tools: [],
      mode: 'refusal',
      latencyMs: Date.now() - started,
    };
  }

  if (routes.length === 0) {
    const llmRoute = await classifyWithLlm(trimmed);
    if (llmRoute) {
      routes = [llmRoute];
      usedLlm = true;
    }
  }

  if (routes.length === 0) {
    return {
      answer: CANONICAL_REFUSAL,
      tools: [],
      mode: 'refusal',
      latencyMs: Date.now() - started,
    };
  }

  // Execute all planned tools in parallel!
  const executed = await Promise.all(routes.map((route) => runTool(route, facts)));
  const traces = executed.map((e) => e.trace);
  const builtItems = executed.map((e) => e.built).filter((b): b is BuiltAnswer => b !== null);

  if (builtItems.length === 0) {
    return {
      answer: CANONICAL_REFUSAL,
      tools: traces,
      mode: 'refusal',
      latencyMs: Date.now() - started,
    };
  }

  const combined: BuiltAnswer =
    builtItems.length === 1
      ? builtItems[0]
      : {
          text: builtItems.map((b) => `• ${b.text}`).join('\n'),
          extraNumbers: builtItems.flatMap((b) => b.extraNumbers ?? []),
        };

  const answer = finalize(combined, facts);
  const hasCompare = routes.some((r) => r.intent === 'compare_players' || r.intent === 'compare_teams');
  const mode: AskResult['mode'] =
    answer === CANONICAL_REFUSAL
      ? 'refusal'
      : usedLlm
        ? 'llm'
        : routes.length > 1
          ? 'parallel'
          : hasCompare
            ? 'compare'
            : 'single';

  return {
    answer,
    tools: traces,
    mode,
    latencyMs: Date.now() - started,
  };
}

/** Contract-compatible string wrapper. */
export async function askMatch(matchId: string, question: string): Promise<string> {
  const result = await askMatchDetailed(matchId, question);
  return result.answer;
}
