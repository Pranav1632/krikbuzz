// Grounded AI analytics, summary, win probability, score projection graphs, and parallel tool-calling
// Ask assistant for real live Cricbuzz matches (/match/cb-<id>).
//
// Design principles:
// - Pure deterministic cricket analytics (win prob, projection curve, over bars, next-over bucket)
//   render instantaneously (0 ms) with zero external latency.
// - AI summaries & open-ended Q&A ALWAYS use getMandatoryLlmProvider() (ignores /admin per-ball pause
//   whenever PLAN2API_KEY is configured), with strict numeric grounding validation and cached results.
// - Falls back cleanly to grounded templates on missing key, timeout, or grounding rejection.

import { getMandatoryLlmProvider } from '../llm/provider';
import { isGroundedText, numberSetFromValues } from '../llm/validators';
import { getLiveMatchDetail, type LiveMatchDetail } from './liveService';
import type { LiveBatter, LiveBowler, LiveScorecardInnings } from '@/lib/portal-types';

export interface LiveWinProbability {
  team1Name: string;
  team1Short: string;
  team1Pct: number;
  team2Name: string;
  team2Short: string;
  team2Pct: number;
  favoredShort: string | null;
  confidence: 'High' | 'Moderate' | 'Even';
  basis: string;
}

export interface LiveProjectionPoint {
  over: number;
  actual: number | null;
  projectedLow: number;
  projectedMid: number;
  projectedHigh: number;
  par: number;
}

export interface LiveOverBar {
  over: number;
  runs: number;
  bucket: '0-5' | '6-10' | '11+';
  hasWicket: boolean;
}

export interface LiveNextOverPrediction {
  nextOver: number | null;
  recommended: '0-5' | '6-10' | '11+';
  probabilities: Array<{ bucket: '0-5' | '6-10' | '11+'; pct: number }>;
  rationale: string;
}

export interface LiveMatchAnalytics {
  formatLabel: string;
  maxOvers: number;
  parRate: number;
  currentRuns: number;
  currentWickets: number;
  currentOvers: number;
  currentRunRate: number;
  projectedScore: { low: number; mid: number; high: number } | null;
  winProbability: LiveWinProbability;
  projection: LiveProjectionPoint[];
  recentOvers: LiveOverBar[];
  nextOverPrediction: LiveNextOverPrediction;
  topBatter: { name: string; team: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: number } | null;
  topBowler: { name: string; team: string; wickets: number; runs: number; overs: string; economy: number } | null;
  totalBoundaries: { fours: number; sixes: number };
}

export interface LiveMatchInsightsResponse {
  matchId: string;
  summary: string;
  highlights: string[];
  tacticalNote: string;
  source: 'ai' | 'fallback';
  model: string | null;
  analytics: LiveMatchAnalytics;
  generatedAt: string;
  cached: boolean;
}

export interface LiveAskToolTrace {
  tool: string;
  ms: number;
  ok: boolean;
}

export interface LiveAskResponse {
  answer: string;
  tools: LiveAskToolTrace[];
  mode: 'single' | 'parallel' | 'compare' | 'llm' | 'refusal';
  latencyMs: number;
  source: 'tools' | 'ai' | 'fallback';
}

interface CachedInsight {
  key: string;
  expiresAt: number;
  payload: Omit<LiveMatchInsightsResponse, 'cached'>;
}

const globalForLiveAi = globalThis as unknown as {
  __kbLiveInsightsCache?: Map<string, CachedInsight>;
};

function getInsightsCache(): Map<string, CachedInsight> {
  if (!globalForLiveAi.__kbLiveInsightsCache) {
    globalForLiveAi.__kbLiveInsightsCache = new Map();
  }
  return globalForLiveAi.__kbLiveInsightsCache;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Converts cricket overs notation (e.g. 14.3 -> 87 balls). */
export function oversToBalls(overs: string | number): number {
  const num = typeof overs === 'number' ? overs : Number.parseFloat(overs);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const whole = Math.floor(num);
  const partial = Math.round((num - whole) * 10);
  return whole * 6 + clamp(partial, 0, 5);
}

function formatParams(match: LiveMatchDetail): { label: string; maxOvers: number; parRate: number } {
  const fmt = `${match.matchFormat} ${match.header.format}`.toUpperCase();
  if (fmt.includes('T10')) return { label: 'T10', maxOvers: match.miniscore?.maxOvers ?? 10, parRate: 10.5 };
  if (fmt.includes('T20') || fmt.includes('HUNDRED')) {
    return { label: 'T20', maxOvers: match.miniscore?.maxOvers ?? 20, parRate: 8.2 };
  }
  if (fmt.includes('ODI') || fmt.includes('LIST A') || fmt.includes('ONE DAY')) {
    return { label: 'ODI', maxOvers: match.miniscore?.maxOvers ?? 50, parRate: 5.4 };
  }
  if (fmt.includes('TEST') || fmt.includes('FIRST') || fmt.includes('FC')) {
    return { label: 'Test', maxOvers: match.miniscore?.maxOvers ?? 90, parRate: 3.4 };
  }
  const fallbackOvers = match.miniscore?.maxOvers ?? 20;
  return {
    label: match.matchFormat || 'Match',
    maxOvers: fallbackOvers,
    parRate: fallbackOvers <= 20 ? 8.2 : fallbackOvers <= 50 ? 5.4 : 3.4,
  };
}

function bucketForRuns(runs: number): '0-5' | '6-10' | '11+' {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function sameTeam(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  return x.length > 0 && y.length > 0 && (x === y || x.includes(y) || y.includes(x));
}

function parseCompletedWinner(match: LiveMatchDetail): 'team1' | 'team2' | 'tie' | null {
  if (match.stateGroup !== 'completed') return null;
  const text = `${match.header.result ?? ''} ${match.header.status ?? ''} ${match.status ?? ''}`.trim();
  const lower = text.toLowerCase();
  if (!lower) return null;
  if (/tie|tied|no result|abandoned|drawn|draw/.test(lower)) return 'tie';
  const winMatch = /^(.+?)\s+won\b/i.exec(text);
  const candidate = winMatch ? winMatch[1].trim() : text;
  const cLower = candidate.toLowerCase();
  const t1Match =
    sameTeam(cLower, match.team1.name) ||
    (match.team1.shortName.length >= 2 && new RegExp(`\\b${escapeRegex(match.team1.shortName.toLowerCase())}\\b`).test(cLower));
  const t2Match =
    sameTeam(cLower, match.team2.name) ||
    (match.team2.shortName.length >= 2 && new RegExp(`\\b${escapeRegex(match.team2.shortName.toLowerCase())}\\b`).test(cLower));
  if (t1Match && !t2Match) return 'team1';
  if (t2Match && !t1Match) return 'team2';
  return null;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pickTopBatter(scorecard: LiveScorecardInnings[]): LiveMatchAnalytics['topBatter'] {
  let best: LiveMatchAnalytics['topBatter'] = null;
  for (const inn of scorecard) {
    for (const b of inn.batsmen) {
      if (!best || b.runs > best.runs || (b.runs === best.runs && b.balls < best.balls)) {
        best = {
          name: b.name,
          team: inn.shortName || inn.teamName,
          runs: b.runs,
          balls: b.balls,
          fours: b.fours,
          sixes: b.sixes,
          strikeRate: Number.isFinite(b.strikeRate) ? round1(b.strikeRate) : 0,
        };
      }
    }
  }
  return best;
}

function pickTopBowler(scorecard: LiveScorecardInnings[]): LiveMatchAnalytics['topBowler'] {
  let best: LiveMatchAnalytics['topBowler'] = null;
  for (const inn of scorecard) {
    for (const bw of inn.bowlers) {
      if (
        !best ||
        bw.wickets > best.wickets ||
        (bw.wickets === best.wickets && bw.runs < best.runs)
      ) {
        best = {
          name: bw.name,
          team: inn.shortName || inn.teamName,
          wickets: bw.wickets,
          runs: bw.runs,
          overs: bw.overs,
          economy: Number.isFinite(bw.economy) ? round2(bw.economy) : 0,
        };
      }
    }
  }
  return best;
}

function extractRecentOvers(match: LiveMatchDetail): LiveOverBar[] {
  const activeInningsId = match.miniscore?.inningsId ?? match.currentInningsId ?? null;
  const byOver = new Map<number, LiveOverBar>();
  for (const item of match.commentary) {
    if (item.type !== 'over-separator' || item.over === null || item.over === undefined) continue;
    if (activeInningsId !== null && item.inningsId !== null && item.inningsId !== activeInningsId) continue;
    const overNum = Math.round(item.over);
    if (!Number.isFinite(overNum) || overNum < 1) continue;
    const runs = typeof item.overRuns === 'number' && Number.isFinite(item.overRuns)
      ? Math.max(0, Math.round(item.overRuns))
      : 0;
    const hasWicket = /\bW\b/i.test(item.overSummary ?? '');
    byOver.set(overNum, {
      over: overNum,
      runs,
      bucket: bucketForRuns(runs),
      hasWicket,
    });
  }
  return Array.from(byOver.values())
    .sort((a, b) => a.over - b.over)
    .slice(-12);
}

/**
 * Pure deterministic analytics derived strictly from LiveMatchDetail.
 * Instant (0 ms), zero LLM calls, safe to call on every render or poll.
 */
export function computeLiveAnalytics(match: LiveMatchDetail): LiveMatchAnalytics {
  const fmt = formatParams(match);
  const mini = match.miniscore;
  const lastInnings = match.scorecard[match.scorecard.length - 1] ?? null;
  const lastScore = match.scores[match.scores.length - 1] ?? null;

  const currentRuns = mini?.runs ?? lastInnings?.runs ?? lastScore?.runs ?? 0;
  const currentWickets = mini?.wickets ?? lastInnings?.wickets ?? lastScore?.wickets ?? 0;
  const oversStr = mini?.overs ?? lastInnings?.overs ?? (lastScore ? String(lastScore.overs) : '0');
  const ballsBowled = oversToBalls(oversStr);
  const currentOvers = round1(ballsBowled / 6);
  const currentRunRate =
    mini?.currentRunRate !== null && mini?.currentRunRate !== undefined
      ? round2(mini.currentRunRate)
      : ballsBowled > 0
        ? round2((currentRuns * 6) / ballsBowled)
        : 0;

  const batTeamName = mini?.batTeamName ?? lastInnings?.teamName ?? lastScore?.teamName ?? '';
  const batIsTeam1 =
    mini?.batTeamId != null && match.team1.id != null
      ? mini.batTeamId === match.team1.id
      : sameTeam(batTeamName, match.team1.name) || sameTeam(batTeamName, match.team1.shortName);
  const batIsTeam2 =
    mini?.batTeamId != null && match.team2.id != null
      ? mini.batTeamId === match.team2.id
      : sameTeam(batTeamName, match.team2.name) || sameTeam(batTeamName, match.team2.shortName);

  // Determine win probability
  let battingPct = 50;
  let basis = 'Even contest — awaiting more deliveries';
  const completedWinner = parseCompletedWinner(match);

  if (completedWinner === 'team1' || completedWinner === 'team2') {
    const t1Pct = completedWinner === 'team1' ? 100 : 0;
    battingPct = batIsTeam1 ? t1Pct : 100 - t1Pct;
    basis = match.header.result || match.header.status || 'Final result';
  } else if (completedWinner === 'tie') {
    battingPct = 50;
    basis = match.header.result || 'Match tied / drawn';
  } else if (mini && mini.target !== null && mini.runsNeeded !== null && mini.ballsRemaining !== null) {
    const needed = mini.runsNeeded;
    const rem = mini.ballsRemaining;
    if (needed <= 0) {
      battingPct = 100;
      basis = 'Target reached';
    } else if (currentWickets >= 10 || rem <= 0) {
      battingPct = 0;
      basis = 'Defending team closed out the chase';
    } else {
      const rrr = mini.requiredRunRate ?? (needed * 6) / rem;
      const wktsInHand = 10 - currentWickets;
      // Logistic model: RR edge, wickets cushion, and late-overs variance
      const rrDiff = currentRunRate - rrr;
      const parEdge = (fmt.parRate - rrr) * 0.28;
      const wktEdge = (wktsInHand - 5) * 0.34;
      const remFactor = Math.min(1, rem / Math.max(12, fmt.maxOvers * 6));
      const logit = rrDiff * 0.3 + parEdge + wktEdge + (wktsInHand >= 6 && rrr <= fmt.parRate * 1.15 ? 0.35 : -0.15) * (1 - remFactor);
      battingPct = Math.round(clamp(100 / (1 + Math.exp(-logit)), 5, 95));
      basis = `Chase model: ${needed} needed off ${rem} balls · RRR ${round2(rrr)} vs CRR ${round2(currentRunRate)}`;
    }
  } else if (ballsBowled >= 6) {
    const wktsLost = currentWickets;
    const rateEdge = (currentRunRate - fmt.parRate) * 0.36;
    const wktEdge = (4 - wktsLost) * 0.14;
    const logit = rateEdge + wktEdge;
    battingPct = Math.round(clamp(100 / (1 + Math.exp(-logit)), 15, 85));
    basis = `1st-innings par model: CRR ${round2(currentRunRate)} vs ${fmt.label} par ${fmt.parRate}`;
  }

  let team1Pct = 50;
  let team2Pct = 50;
  if (completedWinner === 'team1') {
    team1Pct = 100;
    team2Pct = 0;
  } else if (completedWinner === 'team2') {
    team1Pct = 0;
    team2Pct = 100;
  } else if (batIsTeam1 && !batIsTeam2) {
    team1Pct = battingPct;
    team2Pct = 100 - battingPct;
  } else if (batIsTeam2 && !batIsTeam1) {
    team2Pct = battingPct;
    team1Pct = 100 - battingPct;
  } else if (ballsBowled >= 6) {
    team1Pct = battingPct;
    team2Pct = 100 - battingPct;
  }

  const gap = Math.abs(team1Pct - team2Pct);
  const confidence: LiveWinProbability['confidence'] =
    gap >= 30 ? 'High' : gap >= 12 ? 'Moderate' : 'Even';
  const favoredShort =
    team1Pct > team2Pct
      ? match.team1.shortName
      : team2Pct > team1Pct
        ? match.team2.shortName
        : null;

  // Projected final score (for limited overs or active innings)
  const effectiveMaxOvers = Math.max(
    Math.ceil(ballsBowled / 6),
    fmt.label === 'Test' ? Math.min(90, Math.max(30, Math.ceil(ballsBowled / 6) + 20)) : fmt.maxOvers,
  );
  const remainingOvers = Math.max(0, effectiveMaxOvers - ballsBowled / 6);
  const wktsFactor = clamp(1 - currentWickets * 0.032, 0.65, 1.05);
  const baseProjRate = ballsBowled >= 12
    ? currentRunRate * 0.72 + fmt.parRate * 0.28
    : fmt.parRate;
  const projMidRate = Math.max(1.5, baseProjRate * (0.92 + wktsFactor * 0.14));
  const projLowRate = Math.max(1, projMidRate * 0.84);
  const projHighRate = projMidRate * (1.14 + Math.max(0, 6 - currentWickets) * 0.02);

  const projectedScore =
    ballsBowled >= 6 && match.stateGroup !== 'completed'
      ? {
          low: Math.round(currentRuns + remainingOvers * projLowRate),
          mid: Math.round(currentRuns + remainingOvers * projMidRate),
          high: Math.round(currentRuns + remainingOvers * projHighRate),
        }
      : ballsBowled > 0
        ? { low: currentRuns, mid: currentRuns, high: currentRuns }
        : null;

  // Recent overs from commentary over-separator events
  const recentOvers = extractRecentOvers(match);

  // Build score progression & projection curve
  const actualByOver = new Map<number, number>();
  actualByOver.set(0, 0);
  if (recentOvers.length > 0 && ballsBowled > 0) {
    // Reconstruct cumulative runs backwards from current score for known completed overs
    const sortedDesc = [...recentOvers].sort((a, b) => b.over - a.over);
    let running = currentRuns;
    // Account for partial current over if any balls already bowled beyond last completed over
    const partialBalls = ballsBowled % 6;
    if (partialBalls > 0) {
      running = Math.max(0, running - Math.round((partialBalls / 6) * currentRunRate));
    }
    for (const bar of sortedDesc) {
      actualByOver.set(bar.over, Math.max(0, running));
      running -= bar.runs;
    }
  }
  const curWholeOver = Math.floor(ballsBowled / 6);
  if (ballsBowled > 0) {
    actualByOver.set(Math.max(1, Math.round(ballsBowled / 6)), currentRuns);
  }

  const maxCurveOvers = Math.max(1, Math.min(effectiveMaxOvers, 90));
  const stride = maxCurveOvers > 30 ? 2 : 1;
  const projection: LiveProjectionPoint[] = [];
  const startProjOver = ballsBowled / 6;
  const parRateLine =
    mini?.target && fmt.maxOvers > 0 ? mini.target / fmt.maxOvers : fmt.parRate;

  for (let ov = 0; ov <= maxCurveOvers; ov += stride) {
    const actualVal =
      ov === 0
        ? 0
        : actualByOver.has(ov)
          ? actualByOver.get(ov)!
          : ov <= curWholeOver && ballsBowled > 0
            ? Math.round((ov / (ballsBowled / 6)) * currentRuns)
            : null;
    const ahead = Math.max(0, ov - startProjOver);
    const projectedMid =
      ov <= startProjOver
        ? actualVal ?? Math.round(ov * currentRunRate)
        : Math.round(currentRuns + ahead * projMidRate);
    const projectedLow =
      ov <= startProjOver
        ? projectedMid
        : Math.round(currentRuns + ahead * projLowRate);
    const projectedHigh =
      ov <= startProjOver
        ? projectedMid
        : Math.round(currentRuns + ahead * projHighRate);
    projection.push({
      over: ov,
      actual: actualVal,
      projectedLow,
      projectedMid,
      projectedHigh,
      par: Math.round(ov * parRateLine),
    });
  }
  if (projection[projection.length - 1]?.over !== maxCurveOvers) {
    const ahead = Math.max(0, maxCurveOvers - startProjOver);
    projection.push({
      over: maxCurveOvers,
      actual: ballsBowled >= maxCurveOvers * 6 ? currentRuns : null,
      projectedLow: Math.round(currentRuns + ahead * projLowRate),
      projectedMid: Math.round(currentRuns + ahead * projMidRate),
      projectedHigh: Math.round(currentRuns + ahead * projHighRate),
      par: Math.round(maxCurveOvers * parRateLine),
    });
  }

  // Next-over bucket probabilities summing to 100
  const recentAvg =
    recentOvers.length > 0
      ? recentOvers.slice(-3).reduce((sum, o) => sum + o.runs, 0) / Math.min(3, recentOvers.length)
      : currentRunRate > 0
        ? currentRunRate
        : fmt.parRate;
  const deathBoost =
    fmt.label !== 'Test' && maxCurveOvers > 0 && curWholeOver >= maxCurveOvers * 0.75 ? 1.4 : 0;
  const expectedNext = clamp(recentAvg * 0.6 + (currentRunRate || fmt.parRate) * 0.4 + deathBoost, 2, 16);
  const wLow = Math.exp(-Math.pow((expectedNext - 3.5) / 3.8, 2));
  const wMid = Math.exp(-Math.pow((expectedNext - 8.0) / 4.2, 2));
  const wHigh = Math.exp(-Math.pow((expectedNext - 13.0) / 4.8, 2));
  const wSum = wLow + wMid + wHigh;
  let pctLow = Math.round((wLow / wSum) * 100);
  let pctMid = Math.round((wMid / wSum) * 100);
  let pctHigh = 100 - pctLow - pctMid;
  if (pctHigh < 0) {
    pctMid += pctHigh;
    pctHigh = 0;
  }
  const probabilities: LiveNextOverPrediction['probabilities'] = [
    { bucket: '0-5', pct: pctLow },
    { bucket: '6-10', pct: pctMid },
    { bucket: '11+', pct: pctHigh },
  ];
  const recommended = probabilities.reduce((best, cur) => (cur.pct > best.pct ? cur : best)).bucket;
  const nextOver = match.stateGroup === 'completed' ? null : curWholeOver + 1;

  // Boundaries tally across all innings
  let fours = 0;
  let sixes = 0;
  for (const inn of match.scorecard) {
    for (const b of inn.batsmen) {
      fours += b.fours;
      sixes += b.sixes;
    }
  }

  return {
    formatLabel: fmt.label,
    maxOvers: fmt.maxOvers,
    parRate: fmt.parRate,
    currentRuns,
    currentWickets,
    currentOvers,
    currentRunRate,
    projectedScore,
    winProbability: {
      team1Name: match.team1.name,
      team1Short: match.team1.shortName,
      team1Pct,
      team2Name: match.team2.name,
      team2Short: match.team2.shortName,
      team2Pct,
      favoredShort,
      confidence,
      basis,
    },
    projection,
    recentOvers,
    nextOverPrediction: {
      nextOver,
      recommended,
      probabilities,
      rationale:
        recentOvers.length > 0
          ? `Weighted from last ${Math.min(3, recentOvers.length)} over(s) avg ${round1(recentAvg)} and CRR ${round2(currentRunRate)}.`
          : `Based on ${fmt.label} run rate ${round2(currentRunRate || fmt.parRate)}.`,
    },
    topBatter: pickTopBatter(match.scorecard),
    topBowler: pickTopBowler(match.scorecard),
    totalBoundaries: { fours, sixes },
  };
}

function buildCompactSnapshot(match: LiveMatchDetail, analytics: LiveMatchAnalytics): Record<string, unknown> {
  return {
    match: `${match.team1.name} vs ${match.team2.name}`,
    series: match.seriesName,
    desc: match.matchDesc,
    format: analytics.formatLabel,
    state: match.stateGroup,
    status: match.header.status || match.status,
    result: match.header.result,
    toss: match.header.toss,
    venue: match.header.venue,
    scores: match.scores.map((s) => `${s.teamName}: ${s.runs}/${s.wickets} (${s.overs} ov)`),
    current: match.miniscore
      ? {
          batting: match.miniscore.batTeamName,
          runs: match.miniscore.runs,
          wickets: match.miniscore.wickets,
          overs: match.miniscore.overs,
          target: match.miniscore.target,
          runsNeeded: match.miniscore.runsNeeded,
          ballsRemaining: match.miniscore.ballsRemaining,
          crr: match.miniscore.currentRunRate,
          rrr: match.miniscore.requiredRunRate,
          partnership: match.miniscore.partnership,
          striker: match.miniscore.striker
            ? `${match.miniscore.striker.name} ${match.miniscore.striker.runs}(${match.miniscore.striker.balls})`
            : null,
          nonStriker: match.miniscore.nonStriker
            ? `${match.miniscore.nonStriker.name} ${match.miniscore.nonStriker.runs}(${match.miniscore.nonStriker.balls})`
            : null,
          bowler: match.miniscore.bowler
            ? `${match.miniscore.bowler.name} ${match.miniscore.bowler.wickets}/${match.miniscore.bowler.runs} (${match.miniscore.bowler.overs})`
            : null,
        }
      : null,
    winProbability: {
      [match.team1.shortName]: `${analytics.winProbability.team1Pct}%`,
      [match.team2.shortName]: `${analytics.winProbability.team2Pct}%`,
    },
    projectedScore: analytics.projectedScore,
    nextOverPick: analytics.nextOverPrediction.recommended,
    topBatter: analytics.topBatter,
    topBowler: analytics.topBowler,
    boundaries: analytics.totalBoundaries,
    recentOvers: analytics.recentOvers.slice(-6).map((o) => ({ over: o.over, runs: o.runs })),
    inningsSummary: match.scorecard.slice(-2).map((inn) => ({
      team: inn.teamName,
      score: `${inn.runs}/${inn.wickets} (${inn.overs})`,
      rr: inn.runRate,
      extras: inn.extras,
      topBatters: inn.batsmen.slice(0, 4).map((b) => ({
        name: b.name,
        runs: b.runs,
        balls: b.balls,
        fours: b.fours,
        sixes: b.sixes,
        sr: b.strikeRate,
      })),
      topBowlers: inn.bowlers.slice(0, 4).map((bw) => ({
        name: bw.name,
        overs: bw.overs,
        runs: bw.runs,
        wickets: bw.wickets,
        econ: bw.economy,
      })),
    })),
  };
}

function buildFallbackInsights(
  match: LiveMatchDetail,
  analytics: LiveMatchAnalytics,
): { summary: string; highlights: string[]; tacticalNote: string } {
  const scoresText = match.scores
    .map((s) => `${s.shortName || s.teamName} ${s.runs}/${s.wickets} (${s.overs})`)
    .join(' vs ');
  const summaryParts: string[] = [];
  if (scoresText) {
    summaryParts.push(`${match.team1.name} vs ${match.team2.name}: ${scoresText}.`);
  } else {
    summaryParts.push(`${match.team1.name} vs ${match.team2.name} (${match.seriesName}).`);
  }
  if (match.header.status) summaryParts.push(match.header.status.replace(/\.$/, '') + '.');
  if (analytics.topBatter) {
    summaryParts.push(
      `${analytics.topBatter.name} leads batting with ${analytics.topBatter.runs} off ${analytics.topBatter.balls} balls.`,
    );
  }
  const summary = summaryParts.join(' ').slice(0, 380);

  const highlights: string[] = [];
  if (analytics.topBatter) {
    highlights.push(
      `Top batter: ${analytics.topBatter.name} (${analytics.topBatter.team}) ${analytics.topBatter.runs} off ${analytics.topBatter.balls}`,
    );
  }
  if (analytics.topBowler) {
    highlights.push(
      `Best bowling: ${analytics.topBowler.name} (${analytics.topBowler.team}) ${analytics.topBowler.wickets}/${analytics.topBowler.runs} in ${analytics.topBowler.overs}`,
    );
  }
  if (match.miniscore?.target && match.miniscore.runsNeeded !== null) {
    highlights.push(
      `Chase: ${match.miniscore.runsNeeded} needed from ${match.miniscore.ballsRemaining ?? 0} balls (target ${match.miniscore.target})`,
    );
  } else if (analytics.projectedScore && match.stateGroup !== 'completed') {
    highlights.push(
      `Projected total: ${analytics.projectedScore.mid} (range ${analytics.projectedScore.low}–${analytics.projectedScore.high})`,
    );
  } else {
    highlights.push(
      `Boundaries: ${analytics.totalBoundaries.fours} fours and ${analytics.totalBoundaries.sixes} sixes`,
    );
  }
  while (highlights.length < 3) {
    highlights.push(
      `Win prob: ${analytics.winProbability.team1Short} ${analytics.winProbability.team1Pct}% · ${analytics.winProbability.team2Short} ${analytics.winProbability.team2Pct}%`,
    );
  }

  const tacticalNote =
    analytics.winProbability.favoredShort
      ? `${analytics.winProbability.favoredShort} hold the edge (${Math.max(analytics.winProbability.team1Pct, analytics.winProbability.team2Pct)}%). ${analytics.nextOverPrediction.nextOver ? `Next-over model leans ${analytics.nextOverPrediction.recommended} runs.` : ''}`.trim()
      : 'Both sides are level — the next couple of overs should swing momentum.';

  return { summary, highlights: highlights.slice(0, 3), tacticalNote };
}

export async function getLiveMatchInsights(
  id: string,
  options: { forceRefresh?: boolean } = {},
): Promise<LiveMatchInsightsResponse> {
  const { match } = await getLiveMatchDetail(id);
  const analytics = computeLiveAnalytics(match);
  const stateKey = `${match.stateGroup}:${match.scores.map((s) => `${s.runs}/${s.wickets}@${s.overs}`).join(',')}:${match.header.status}`;
  const cache = getInsightsCache();
  const cached = cache.get(match.id);
  const now = Date.now();

  if (!options.forceRefresh && cached && cached.key === stateKey && cached.expiresAt > now) {
    return { ...cached.payload, analytics, cached: true };
  }

  const fallback = buildFallbackInsights(match, analytics);
  let output = fallback;
  let source: 'ai' | 'fallback' = 'fallback';
  let model: string | null = null;

  try {
    const provider = getMandatoryLlmProvider();
    if (provider.kind === 'plan2api' && provider.generateLiveInsights) {
      const snapshot = buildCompactSnapshot(match, analytics);
      const raw = await provider.generateLiveInsights({ snapshot });
      if (raw) {
        const allowed = numberSetFromValues([snapshot, match.scores, match.miniscore, analytics.winProbability, analytics.projectedScore]);
        const summaryOk = isGroundedText(raw.summary, allowed, { maxLength: 420 });
        const highlightsOk =
          raw.highlights.length === 3 &&
          raw.highlights.every((line) => isGroundedText(line, allowed, { maxLength: 180 }));
        const noteOk = isGroundedText(raw.tacticalNote, allowed, { maxLength: 260 });
        if (summaryOk && highlightsOk && noteOk) {
          output = raw;
          source = 'ai';
          model = (process.env.PLAN2API_MODEL ?? 'gemini/gemini-4-hydrogen-xhigh').trim();
        } else {
          console.warn(`[live-ai] insights for ${match.id} rejected by grounding validator`);
        }
      }
    }
  } catch (err) {
    console.error('[live-ai] insights generation failed:', err);
  }

  const payload: Omit<LiveMatchInsightsResponse, 'cached'> = {
    matchId: match.id,
    summary: output.summary,
    highlights: output.highlights,
    tacticalNote: output.tacticalNote,
    source,
    model,
    analytics,
    generatedAt: new Date(now).toISOString(),
  };

  const ttlMs = match.stateGroup === 'live' ? 90_000 : 10 * 60_000;
  cache.set(match.id, { key: stateKey, expiresAt: now + ttlMs, payload });
  if (cache.size > 60) {
    const firstKey = cache.keys().next().value;
    if (firstKey) cache.delete(firstKey);
  }
  return { ...payload, cached: false };
}

// ── Parallel grounded Ask-the-Match for real live matches ─────────────────────────────────

type LiveToolFn = (match: LiveMatchDetail, analytics: LiveMatchAnalytics) => string | null;

function findPlayerBatter(match: LiveMatchDetail, lowerQ: string): LiveBatter | null {
  let best: LiveBatter | null = null;
  for (const inn of match.scorecard) {
    for (const b of inn.batsmen) {
      const n = b.name.toLowerCase();
      if (lowerQ.includes(n) || (n.split(' ').pop() && n.split(' ').pop()!.length > 3 && lowerQ.includes(n.split(' ').pop()!))) {
        if (!best || b.runs > best.runs) best = b;
      }
    }
  }
  return best;
}

function findPlayerBowler(match: LiveMatchDetail, lowerQ: string): LiveBowler | null {
  let best: LiveBowler | null = null;
  for (const inn of match.scorecard) {
    for (const bw of inn.bowlers) {
      const n = bw.name.toLowerCase();
      if (lowerQ.includes(n) || (n.split(' ').pop() && n.split(' ').pop()!.length > 3 && lowerQ.includes(n.split(' ').pop()!))) {
        if (!best || bw.wickets > best.wickets) best = bw;
      }
    }
  }
  return best;
}

const LIVE_TOOLS: Record<string, LiveToolFn> = {
  live_score: (match) => {
    if (match.scores.length === 0) return `No score posted yet for ${match.team1.name} vs ${match.team2.name}. ${match.header.status}`;
    const lines = match.scores.map((s) => `${s.teamName}: ${s.runs}/${s.wickets} in ${s.overs} ov`);
    return `Score — ${lines.join(' | ')}. ${match.header.status}`;
  },
  win_probability: (_match, analytics) => {
    const wp = analytics.winProbability;
    const proj = analytics.projectedScore ? ` Projected score: ${analytics.projectedScore.mid} (range ${analytics.projectedScore.low}–${analytics.projectedScore.high}).` : '';
    return `Win probability: ${wp.team1Short} ${wp.team1Pct}% vs ${wp.team2Short} ${wp.team2Pct}% (${wp.confidence} edge). ${wp.basis}.${proj}`;
  },
  next_over_prediction: (_match, analytics) => {
    const p = analytics.nextOverPrediction;
    const probs = p.probabilities.map((x) => `${x.bucket}: ${x.pct}%`).join(', ');
    return `Next-over model favors ${p.recommended} runs (${probs}). ${p.rationale}`;
  },
  top_scorer: (_match, analytics) => {
    if (!analytics.topBatter) return 'No batting figures published yet.';
    const b = analytics.topBatter;
    return `Top scorer: ${b.name} (${b.team}) — ${b.runs} off ${b.balls} balls (${b.fours} fours, ${b.sixes} sixes, SR ${b.strikeRate}).`;
  },
  top_bowler: (_match, analytics) => {
    if (!analytics.topBowler) return 'No bowling figures published yet.';
    const bw = analytics.topBowler;
    return `Leading wicket-taker: ${bw.name} (${bw.team}) — ${bw.wickets}/${bw.runs} in ${bw.overs} ov (Econ ${bw.economy}).`;
  },
  at_crease: (match) => {
    const mini = match.miniscore;
    if (!mini) return 'Live crease details are not available right now.';
    const parts: string[] = [];
    if (mini.striker) parts.push(`${mini.striker.name}* ${mini.striker.runs}(${mini.striker.balls})`);
    if (mini.nonStriker) parts.push(`${mini.nonStriker.name} ${mini.nonStriker.runs}(${mini.nonStriker.balls})`);
    if (mini.bowler) parts.push(`Bowling: ${mini.bowler.name} ${mini.bowler.wickets}/${mini.bowler.runs} (${mini.bowler.overs})`);
    return parts.length > 0 ? parts.join(' · ') : 'No crease data yet.';
  },
  compare_batters: (match) => {
    const all = match.scorecard
      .flatMap((inn) => inn.batsmen.map((b) => ({ ...b, team: inn.shortName })))
      .sort((a, b) => b.runs - a.runs)
      .slice(0, 2);
    if (all.length < 2) return null;
    return `Top batters compared: ${all[0].name} (${all[0].team}) ${all[0].runs} off ${all[0].balls} (SR ${all[0].strikeRate}) vs ${all[1].name} (${all[1].team}) ${all[1].runs} off ${all[1].balls} (SR ${all[1].strikeRate}).`;
  },
  compare_bowlers: (match) => {
    const all = match.scorecard
      .flatMap((inn) => inn.bowlers.map((bw) => ({ ...bw, team: inn.shortName })))
      .sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)
      .slice(0, 2);
    if (all.length < 2) return null;
    return `Top bowlers compared: ${all[0].name} (${all[0].team}) ${all[0].wickets}/${all[0].runs} (${all[0].overs}, econ ${all[0].economy}) vs ${all[1].name} (${all[1].team}) ${all[1].wickets}/${all[1].runs} (${all[1].overs}, econ ${all[1].economy}).`;
  },
  recent_overs: (_match, analytics) => {
    if (analytics.recentOvers.length === 0) return 'No completed over summaries available yet.';
    const list = analytics.recentOvers.slice(-6).map((o) => `Ov ${o.over}: ${o.runs}${o.hasWicket ? ' (W)' : ''}`);
    return `Recent overs: ${list.join(' · ')}.`;
  },
  boundaries: (_match, analytics) =>
    `Total boundaries so far: ${analytics.totalBoundaries.fours} fours and ${analytics.totalBoundaries.sixes} sixes.`,
  venue_toss: (match) => {
    const parts: string[] = [];
    if (match.header.venue) parts.push(`Venue: ${match.header.venue}`);
    if (match.header.toss) parts.push(`Toss: ${match.header.toss}`);
    return parts.length > 0 ? parts.join(' · ') : null;
  },
};

function planLiveTools(question: string): { tools: string[]; mode: 'single' | 'parallel' | 'compare' } {
  const q = question.toLowerCase();
  const tools = new Set<string>();
  const wantsCompare = /\b(compare|vs\.?|versus|better|head to head)\b/.test(q);

  if (/\b(score|status|winning|result|summary|equation|target|need)\b/.test(q)) tools.add('live_score');
  if (/\b(win|prob|probability|chance|favour|favor|edge|predict|projection|projected)\b/.test(q)) tools.add('win_probability');
  if (/\b(next over|bucket|0-5|6-10|11\+)\b/.test(q)) tools.add('next_over_prediction');
  if (/\b(top|highest|most runs|leading batter|best bat|who is scoring)\b/.test(q)) tools.add('top_scorer');
  if (/\b(wicket|bowler|bowling|best bowl|most wickets)\b/.test(q)) tools.add(wantsCompare ? 'compare_bowlers' : 'top_bowler');
  if (/\b(crease|striker|batting now|currently)\b/.test(q)) tools.add('at_crease');
  if (/\b(recent|last over|overs|momentum)\b/.test(q)) tools.add('recent_overs');
  if (/\b(four|six|boundar)\b/.test(q)) tools.add('boundaries');
  if (/\b(venue|ground|stadium|toss|where)\b/.test(q)) tools.add('venue_toss');
  if (wantsCompare && !tools.has('compare_bowlers')) tools.add('compare_batters');

  const list = Array.from(tools).slice(0, 4);
  if (wantsCompare) return { tools: list.length ? list : ['compare_batters'], mode: 'compare' };
  if (list.length > 1) return { tools: list, mode: 'parallel' };
  return { tools: list, mode: 'single' };
}

export async function askLiveMatch(id: string, question: string): Promise<LiveAskResponse> {
  const started = Date.now();
  const trimmed = question.trim();
  const { match } = await getLiveMatchDetail(id);
  const analytics = computeLiveAnalytics(match);

  // Check if asking about a specific player first
  const lowerQ = trimmed.toLowerCase();
  const namedBat = findPlayerBatter(match, lowerQ);
  const namedBowl = findPlayerBowler(match, lowerQ);
  const plan = planLiveTools(trimmed);

  // Parallel tool execution
  const toolCalls: Array<Promise<{ trace: LiveAskToolTrace; text: string | null }>> = [];
  for (const name of plan.tools) {
    const fn = LIVE_TOOLS[name];
    if (!fn) continue;
    toolCalls.push(
      (async () => {
        const t0 = Date.now();
        const text = fn(match, analytics);
        return { trace: { tool: name, ms: Math.max(1, Date.now() - t0), ok: Boolean(text) }, text };
      })(),
    );
  }
  if (namedBat && !plan.tools.includes('compare_batters')) {
    toolCalls.push(
      (async () => {
        const t0 = Date.now();
        const text = `${namedBat.name}: ${namedBat.runs} runs off ${namedBat.balls} balls (${namedBat.fours} fours, ${namedBat.sixes} sixes, SR ${namedBat.strikeRate})${namedBat.outDesc ? ` — ${namedBat.outDesc}` : namedBat.isStriker ? ' (not out)' : ''}.`;
        return { trace: { tool: 'player_batting', ms: Math.max(1, Date.now() - t0), ok: true }, text };
      })(),
    );
  }
  if (namedBowl && !plan.tools.includes('compare_bowlers')) {
    toolCalls.push(
      (async () => {
        const t0 = Date.now();
        const text = `${namedBowl.name} (bowling): ${namedBowl.wickets}/${namedBowl.runs} in ${namedBowl.overs} overs (${namedBowl.maidens} maidens, econ ${namedBowl.economy}).`;
        return { trace: { tool: 'player_bowling', ms: Math.max(1, Date.now() - t0), ok: true }, text };
      })(),
    );
  }

  // If the question doesn't hit known tools, use the mandatory real LLM with strict numeric grounding.
  if (toolCalls.length === 0) {
    try {
      const provider = getMandatoryLlmProvider();
      if (provider.kind === 'plan2api' && provider.answerLiveQuestion) {
        const t0 = Date.now();
        const snapshot = buildCompactSnapshot(match, analytics);
        const answer = await provider.answerLiveQuestion({ question: trimmed, snapshot });
        const ms = Math.max(1, Date.now() - t0);
        if (answer) {
          const allowed = numberSetFromValues([snapshot, match.scores, match.miniscore, analytics.winProbability, analytics.projectedScore]);
          if (isGroundedText(answer, allowed, { maxLength: 420 })) {
            return {
              answer,
              tools: [{ tool: 'live_llm_grounded', ms, ok: true }],
              mode: 'llm',
              latencyMs: Math.max(1, Date.now() - started),
              source: 'ai',
            };
          }
        }
      }
    } catch (err) {
      console.error('[live-ai] ask LLM failed:', err);
    }
    const fallback = buildFallbackInsights(match, analytics).summary;
    return {
      answer: `I only answer from this live match's scorecard and commentary data. Here's what is confirmed right now: ${fallback}`,
      tools: [{ tool: 'live_score_guard', ms: 1, ok: true }],
      mode: 'refusal',
      latencyMs: Math.max(1, Date.now() - started),
      source: 'fallback',
    };
  }

  const results = await Promise.all(toolCalls);
  const traces = results.map((r) => r.trace);
  const lines = results.map((r) => r.text).filter((t): t is string => Boolean(t));
  const answer =
    lines.length > 0
      ? lines.join('\n')
      : "That detail isn't published on this match's live feed yet.";

  return {
    answer,
    tools: traces,
    mode: lines.length > 1 && plan.mode === 'single' ? 'parallel' : plan.mode,
    latencyMs: Math.max(1, Date.now() - started),
    source: 'tools',
  };
}

// ── Optional Sign-In AI Commentary Upgrade for Real Live Matches ──────────────────────────

export interface LiveCommentaryAiResponse {
  matchId: string;
  matchLabel: string;
  enhanced: Record<string, { text: string; source: 'ai' | 'fallback' }>;
  source: 'ai' | 'fallback';
  cached: boolean;
}

const globalForCommAi = globalThis as unknown as {
  __kbLiveCommAiCache?: Map<string, { key: string; expiresAt: number; payload: Omit<LiveCommentaryAiResponse, 'cached'> }>;
};

function getCommAiCache() {
  if (!globalForCommAi.__kbLiveCommAiCache) {
    globalForCommAi.__kbLiveCommAiCache = new Map();
  }
  return globalForCommAi.__kbLiveCommAiCache;
}

export async function enhanceLiveMatchCommentary(id: string): Promise<LiveCommentaryAiResponse> {
  const { match } = await getLiveMatchDetail(id);
  const matchLabel = `${match.team1.shortName} vs ${match.team2.shortName}`;
  const targets = match.commentary
    .filter((c) => c.type === 'commentary' && c.text.trim().length > 0)
    .slice(0, 6);

  const key = targets.map((t) => t.key).join('|');
  const cache = getCommAiCache();
  const cached = cache.get(match.id);
  const now = Date.now();
  if (cached && cached.key === key && cached.expiresAt > now) {
    return { ...cached.payload, cached: true };
  }

  const enhanced: Record<string, { text: string; source: 'ai' | 'fallback' }> = {};
  for (const t of targets) {
    const prefix = t.isWicket ? 'BIG WICKET — ' : t.isBoundary ? 'BOUNDARY — ' : '';
    enhanced[t.key] = { text: `${prefix}${t.text.trim()}`, source: 'fallback' };
  }
  let overallSource: 'ai' | 'fallback' = 'fallback';

  if (targets.length > 0) {
    try {
      const provider = getMandatoryLlmProvider();
      if (provider.kind === 'plan2api' && provider.enhanceLiveCommentary) {
        const raw = await provider.enhanceLiveCommentary({
          matchLabel,
          lines: targets.map((t) => ({
            key: t.key,
            text: t.text,
            isWicket: t.isWicket,
            isBoundary: t.isBoundary,
          })),
        });
        if (raw && raw.lines.length > 0) {
          let accepted = 0;
          for (const out of raw.lines) {
            const orig = targets.find((t) => t.key === out.key);
            if (!orig) continue;
            const allowed = numberSetFromValues([orig.text, orig.over, orig.ball, orig.ballMetric, match.scores]);
            if (isGroundedText(out.text, allowed, { maxLength: 220 })) {
              enhanced[out.key] = { text: out.text, source: 'ai' };
              accepted += 1;
            }
          }
          if (accepted > 0) overallSource = 'ai';
        }
      }
    } catch (err) {
      console.error('[live-ai] commentary enhancement failed:', err);
    }
  }

  const payload: Omit<LiveCommentaryAiResponse, 'cached'> = {
    matchId: match.id,
    matchLabel,
    enhanced,
    source: overallSource,
  };
  cache.set(match.id, { key, expiresAt: now + 120_000, payload });
  return { ...payload, cached: false };
}
