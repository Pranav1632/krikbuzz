import { battingTeamFor, bowlingTeamFor } from './teams';

export const OVERS_PER_INNINGS = 20;
export const BALLS_PER_OVER = 6;
export const TOTAL_BALLS_PER_INNINGS = OVERS_PER_INNINGS * BALLS_PER_OVER;
export const MAX_WICKETS = 10;

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye' | null;
export type WicketType = 'bowled' | 'caught' | 'lbw' | 'stumped';

export interface BatterStats {
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
}

export interface BowlerStats {
  balls: number;
  runs: number;
  wickets: number;
}

export interface FirstInningsSummary {
  team: string;
  runs: number;
  wickets: number;
  legalBalls: number;
}

export interface MatchState {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  /** Legal deliveries bowled in this innings (0..120). */
  legalBalls: number;
  /** All deliveries bowled in the current over, including wides and no-balls. */
  deliveriesInOver: number;
  striker: string;
  nonStriker: string;
  bowler: string;
  nextBatterIdx: number;
  order: string[];
  batters: Record<string, BatterStats>;
  bowlers: string[];
  bowlerStats: Record<string, BowlerStats>;
  teamStats: { fours: number; sixes: number; extras: number; dots: number };
  target: number | null;
  firstInnings: FirstInningsSummary | null;
  lastWicket: string | null;
  result: string | null;
}

/** A single delivery as decided by the simulator before any cricket rules are applied. */
export interface DeliveryOutcome {
  /** Total team runs scored on this delivery (batRuns + extraRuns). */
  runs: number;
  batRuns: number;
  extraRuns: number;
  extraType: ExtraType;
  /** False only for wides and no-balls. */
  isLegal: boolean;
  isWicket: boolean;
  wicketType: WicketType | null;
}

export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  /** Display overs, e.g. "4.2" = 4 overs and 2 legal balls. */
  overs: string;
  legalBalls: number;
  runRate: number;
}

/** Ball fields produced by applyBall (before seq/cycle/createdAt are assigned). */
export interface BallEvent {
  innings: 1 | 2;
  /** 0-based over index at the moment of delivery. */
  over: number;
  /** 1-based delivery number within the over (illegal deliveries included). */
  ballInOver: number;
  /** Cumulative legal balls in the innings after this delivery. */
  legalBallNo: number;
  runs: number;
  batRuns: number;
  extraRuns: number;
  extraType: ExtraType;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: WicketType | null;
  dismissed: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  score: ScoreSnapshot;
}

export interface ApplyFlags {
  /** True when this delivery was the 6th legal ball of an over. */
  overCompleted: boolean;
  /** True when the innings ended on this delivery (all out, 20 overs, target reached). */
  inningsEnded: boolean;
  /** True when this delivery ended the second innings (and so the match/cycle). */
  matchEnded: boolean;
  /** True when a new demo cycle starts in nextState. */
  cycleCompleted: boolean;
}

export interface InningsFacts {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  firstInningsRuns: number | null;
  topBatter: (BatterStats & { name: string }) | null;
  topBowler: (BowlerStats & { name: string }) | null;
  fours: number;
  sixes: number;
  extras: number;
  dots: number;
  result: 'innings_break' | 'chased' | 'tied' | 'defended';
  resultText: string | null;
}

export interface ApplyResult {
  ball: BallEvent;
  nextState: MatchState;
  flags: ApplyFlags;
  /** Present only when an innings ended on this delivery. */
  inningsFacts: InningsFacts | null;
}

export function oversString(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  return `${Math.floor(safe / BALLS_PER_OVER)}.${safe % BALLS_PER_OVER}`;
}

export function calcRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round((runs / (legalBalls / BALLS_PER_OVER)) * 100) / 100;
}

export function currentOver(state: Pick<MatchState, 'legalBalls'>): number {
  return Math.floor(state.legalBalls / BALLS_PER_OVER);
}

export function scoreOf(state: Pick<MatchState, 'runs' | 'wickets' | 'legalBalls'>): ScoreSnapshot {
  return {
    runs: state.runs,
    wickets: state.wickets,
    overs: oversString(state.legalBalls),
    legalBalls: state.legalBalls,
    runRate: calcRunRate(state.runs, state.legalBalls),
  };
}

/**
 * Builds the state at the start of an innings.
 * Innings 1 = Mumbai Mavericks bat; innings 2 = Chennai Chargers chase firstInnings.runs + 1.
 */
export function createInningsState(
  innings: 1 | 2,
  firstInnings: FirstInningsSummary | null,
): MatchState {
  const batting = battingTeamFor(innings);
  const bowling = bowlingTeamFor(innings);
  const order = [...batting.players];
  const bowlers = [...bowling.bowlers];
  const batters: Record<string, BatterStats> = {};
  for (const name of order) {
    batters[name] = { runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
  }
  const bowlerStats: Record<string, BowlerStats> = {};
  for (const name of bowlers) {
    bowlerStats[name] = { balls: 0, runs: 0, wickets: 0 };
  }
  const target = innings === 2 && firstInnings ? firstInnings.runs + 1 : null;
  return {
    innings,
    battingTeam: batting.name,
    bowlingTeam: bowling.name,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    deliveriesInOver: 0,
    striker: order[0],
    nonStriker: order[1],
    bowler: bowlers[0],
    nextBatterIdx: 2,
    order,
    batters,
    bowlers,
    bowlerStats,
    teamStats: { fours: 0, sixes: 0, extras: 0, dots: 0 },
    target,
    firstInnings,
    lastWicket: null,
    result: null,
  };
}

/** Fresh match state: start of a new demo cycle (innings 1, 0/0). */
export function createFreshState(): MatchState {
  return createInningsState(1, null);
}

export interface PredictionWindow {
  open: boolean;
  innings: 1 | 2 | null;
  over: number | null;
}

/**
 * Single source of truth for which over can be predicted right now.
 * - No delivery bowled in the current over yet => the current (not yet started) over is open.
 * - Mid-over => the next over is open, except after over 19 of innings 1 where innings 2 over 0 opens.
 * - After over 19 of innings 2 => closed (a cycle reset opens the new cycle's innings 1 over 0).
 */
export function predictionWindow(
  state: Pick<MatchState, 'innings' | 'legalBalls' | 'deliveriesInOver'>,
): PredictionWindow {
  const over = Math.floor(state.legalBalls / BALLS_PER_OVER);
  if (state.deliveriesInOver === 0) {
    return { open: true, innings: state.innings, over };
  }
  if (over >= OVERS_PER_INNINGS - 1) {
    if (state.innings === 1) {
      return { open: true, innings: 2, over: 0 };
    }
    return { open: false, innings: null, over: null };
  }
  return { open: true, innings: state.innings, over: over + 1 };
}

export interface MatchSituation {
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number;
  requiredRate: number | null;
}

/** Derived chase state for the scoreboard (pure; used by REST summaries and live events). */
export function matchSituation(
  state: Pick<MatchState, 'innings' | 'target' | 'runs' | 'legalBalls'>,
): MatchSituation {
  const ballsRemaining = Math.max(0, TOTAL_BALLS_PER_INNINGS - state.legalBalls);
  const runsNeeded =
    state.innings === 2 && state.target !== null ? Math.max(0, state.target - state.runs) : null;
  const requiredRate =
    runsNeeded !== null && ballsRemaining > 0 ? calcRunRate(runsNeeded, ballsRemaining) : null;
  return {
    target: state.innings === 2 ? state.target : null,
    runsNeeded,
    ballsRemaining,
    requiredRate,
  };
}

export function bucketForRuns(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 for the exact bucket, 3 for an adjacent bucket, 0 otherwise (0-5 vs 11+ = 0). */
export function pointsForPrediction(predicted: Bucket, actual: Bucket): number {
  if (predicted === actual) return 10;
  if (predicted === '0-5' && actual === '6-10') return 3;
  if (predicted === '6-10' && actual === '0-5') return 3;
  if (predicted === '6-10' && actual === '11+') return 3;
  if (predicted === '11+' && actual === '6-10') return 3;
  return 0;
}

function compareBatters(
  a: { name: string } & BatterStats,
  b: { name: string } & BatterStats,
): number {
  return (
    b.runs - a.runs ||
    b.sixes - a.sixes ||
    b.fours - a.fours ||
    a.balls - b.balls ||
    a.name.localeCompare(b.name)
  );
}

function compareBowlers(
  a: { name: string } & BowlerStats,
  b: { name: string } & BowlerStats,
): number {
  return (
    b.wickets - a.wickets ||
    a.runs - b.runs ||
    a.balls - b.balls ||
    a.name.localeCompare(b.name)
  );
}

/** Deterministic snapshot of a just-completed innings (used for G2 summary + grounding). */
export function computeInningsFacts(state: MatchState): InningsFacts {
  const batterList = Object.entries(state.batters).map(([name, stats]) => ({ name, ...stats }));
  const bowlerList = Object.entries(state.bowlerStats).map(([name, stats]) => ({ name, ...stats }));

  const sortedBatters = [...batterList].sort(compareBatters);
  const sortedBowlers = [...bowlerList].sort(compareBowlers);

  const topBatterCandidate = sortedBatters[0];
  const topBatter = topBatterCandidate && topBatterCandidate.runs > 0 ? topBatterCandidate : null;
  const topBowlerCandidate = sortedBowlers[0];
  const topBowler = topBowlerCandidate && topBowlerCandidate.wickets > 0 ? topBowlerCandidate : null;

  let result: InningsFacts['result'] = 'innings_break';
  let resultText: string | null = null;
  const target = state.target;

  if (state.innings === 2 && target !== null) {
    if (state.runs >= target) {
      result = 'chased';
      const wicketsLeft = MAX_WICKETS - state.wickets;
      const ballsLeft = Math.max(0, TOTAL_BALLS_PER_INNINGS - state.legalBalls);
      const wUnit = wicketsLeft === 1 ? 'wicket' : 'wickets';
      const bUnit = ballsLeft === 1 ? 'ball' : 'balls';
      resultText = `${state.battingTeam} won by ${wicketsLeft} ${wUnit} (${ballsLeft} ${bUnit} remaining)`;
    } else if (state.runs === target - 1) {
      result = 'tied';
      resultText = 'Match tied';
    } else {
      result = 'defended';
      const margin = target - 1 - state.runs;
      const rUnit = margin === 1 ? 'run' : 'runs';
      resultText = `${state.bowlingTeam} won by ${margin} ${rUnit}`;
    }
  }

  return {
    innings: state.innings,
    battingTeam: state.battingTeam,
    bowlingTeam: state.bowlingTeam,
    runs: state.runs,
    wickets: state.wickets,
    legalBalls: state.legalBalls,
    overs: oversString(state.legalBalls),
    runRate: calcRunRate(state.runs, state.legalBalls),
    target,
    firstInningsRuns: state.firstInnings?.runs ?? null,
    topBatter,
    topBowler,
    fours: state.teamStats.fours,
    sixes: state.teamStats.sixes,
    extras: state.teamStats.extras,
    dots: state.teamStats.dots,
    result,
    resultText,
  };
}

/**
 * Pure, rule-enforcing cricket delivery application.
 * Supports legal-ball wickets only (bowled/caught/lbw/stumped) and no runs on a wicket.
 * Handles: extras (wide/no-ball don't advance the over; byes/legbyes do), strike rotation,
 * end-of-over strike swap + bowler change, all-out, 20 overs, chase completion mid-over,
 * tie, innings transition, and immediate demo cycle restart.
 */
export function applyBall(state: MatchState, outcome: DeliveryOutcome): ApplyResult {
  if (outcome.isWicket && !outcome.isLegal) {
    throw new Error('Only legal-ball wickets are supported');
  }
  if (outcome.isWicket && outcome.runs > 0) {
    throw new Error('Wickets with runs are not supported');
  }
  if (outcome.runs !== outcome.batRuns + outcome.extraRuns) {
    throw new Error('runs must equal batRuns + extraRuns');
  }

  const s: MatchState = structuredClone(state);

  const overAtDelivery = Math.floor(s.legalBalls / BALLS_PER_OVER);
  const ballInOver = s.deliveriesInOver + 1;
  const batter = s.striker;
  const nonStriker = s.nonStriker;
  const bowler = s.bowler;
  const innings = s.innings;
  const dismissed = outcome.isWicket ? batter : null;

  // ── Runs & statistics ────────────────────────────────────────────────
  s.runs += outcome.runs;

  const batterStats = s.batters[batter];
  if (!batterStats) throw new Error(`Unknown batter: ${batter}`);
  if (outcome.extraType !== 'wide') {
    batterStats.balls += 1;
  }
  batterStats.runs += outcome.batRuns;
  if (outcome.batRuns === 4) batterStats.fours += 1;
  if (outcome.batRuns === 6) batterStats.sixes += 1;

  const bowlerStats = s.bowlerStats[bowler];
  if (!bowlerStats) throw new Error(`Unknown bowler: ${bowler}`);
  const byesOrLegbyes =
    outcome.extraType === 'bye' || outcome.extraType === 'legbye' ? outcome.extraRuns : 0;
  bowlerStats.runs += outcome.runs - byesOrLegbyes;
  if (outcome.isLegal) bowlerStats.balls += 1;
  if (outcome.isWicket) bowlerStats.wickets += 1;

  if (outcome.batRuns === 4) s.teamStats.fours += 1;
  if (outcome.batRuns === 6) s.teamStats.sixes += 1;
  s.teamStats.extras += outcome.extraRuns;
  if (outcome.isLegal && outcome.runs === 0) s.teamStats.dots += 1;

  // ── Deliveries / legal balls ─────────────────────────────────────────
  s.deliveriesInOver += 1;
  if (outcome.isLegal) s.legalBalls += 1;

  // ── Strike rotation on odd runs ──────────────────────────────────────
  let crossed = false;
  if (!outcome.isWicket) {
    if (outcome.extraType === 'wide') {
      // The mandatory wide run does not involve running; only additional runs do.
      crossed = (outcome.runs - 1) % 2 === 1;
    } else if (outcome.extraType === 'noball') {
      crossed = outcome.batRuns % 2 === 1;
    } else {
      crossed = outcome.runs % 2 === 1;
    }
  }
  if (crossed) {
    const tmp = s.striker;
    s.striker = s.nonStriker;
    s.nonStriker = tmp;
  }

  // ── Wicket: mark out and bring in the next batter on strike ──────────
  if (outcome.isWicket) {
    s.wickets += 1;
    batterStats.out = true;
    const wType = outcome.wicketType ?? 'bowled';
    s.lastWicket = `${batter} ${wType} b ${bowler}`;
    if (s.wickets < MAX_WICKETS) {
      const nextBatter = s.order[s.nextBatterIdx];
      if (!nextBatter) throw new Error('No next batter available');
      s.nextBatterIdx += 1;
      s.striker = nextBatter;
    }
  }

  // ── Innings / match end checks ───────────────────────────────────────
  const allOut = s.wickets >= MAX_WICKETS;
  const oversDone = s.legalBalls >= TOTAL_BALLS_PER_INNINGS;
  const targetReached = s.innings === 2 && s.target !== null && s.runs >= s.target;
  const inningsEnded = allOut || oversDone || targetReached;
  const overCompleted = outcome.isLegal && s.legalBalls % BALLS_PER_OVER === 0;

  const ball: BallEvent = {
    innings,
    over: overAtDelivery,
    ballInOver,
    legalBallNo: s.legalBalls,
    runs: outcome.runs,
    batRuns: outcome.batRuns,
    extraRuns: outcome.extraRuns,
    extraType: outcome.extraType,
    isLegal: outcome.isLegal,
    isWicket: outcome.isWicket,
    wicketType: outcome.isWicket ? (outcome.wicketType ?? 'bowled') : null,
    dismissed,
    batter,
    nonStriker,
    bowler,
    score: scoreOf(s),
  };

  if (inningsEnded) {
    const inningsFacts = computeInningsFacts(s);
    let nextState: MatchState;
    let matchEnded = false;

    if (s.innings === 1) {
      const firstInnings: FirstInningsSummary = {
        team: s.battingTeam,
        runs: s.runs,
        wickets: s.wickets,
        legalBalls: s.legalBalls,
      };
      nextState = createInningsState(2, firstInnings);
    } else {
      matchEnded = true;
      nextState = createFreshState();
    }

    return {
      ball,
      nextState,
      flags: {
        overCompleted,
        inningsEnded: true,
        matchEnded,
        cycleCompleted: matchEnded,
      },
      inningsFacts,
    };
  }

  // ── Over complete: swap strike, reset over counters, next bowler ─────
  if (overCompleted) {
    const tmp = s.striker;
    s.striker = s.nonStriker;
    s.nonStriker = tmp;
    s.deliveriesInOver = 0;
    const nextBowlerIdx = Math.floor(s.legalBalls / BALLS_PER_OVER) % s.bowlers.length;
    s.bowler = s.bowlers[nextBowlerIdx];
    if (!s.bowlerStats[s.bowler]) {
      s.bowlerStats[s.bowler] = { balls: 0, runs: 0, wickets: 0 };
    }
  }

  return {
    ball,
    nextState: s,
    flags: { overCompleted, inningsEnded: false, matchEnded: false, cycleCompleted: false },
    inningsFacts: null,
  };
}
