import { describe, expect, it } from 'vitest';
import {
  applyBall,
  BUCKETS,
  bucketForRuns,
  createFreshState,
  createInningsState,
  matchSituation,
  predictionWindow,
  pointsForPrediction,
  scoreOf,
  type ApplyFlags,
  type Bucket,
  type DeliveryOutcome,
  type MatchState,
} from '@/server/domain/cricket';
import { createSeededRng, nextOutcome } from '@/server/domain/simulator';
import { TEAM_A, TEAM_B } from '@/server/domain/teams';

const dot: DeliveryOutcome = {
  runs: 0,
  batRuns: 0,
  extraRuns: 0,
  extraType: null,
  isLegal: true,
  isWicket: false,
  wicketType: null,
};

function runs(n: number): DeliveryOutcome {
  return { ...dot, runs: n, batRuns: n };
}

const wide: DeliveryOutcome = {
  runs: 1,
  batRuns: 0,
  extraRuns: 1,
  extraType: 'wide',
  isLegal: false,
  isWicket: false,
  wicketType: null,
};

const noBallFour: DeliveryOutcome = {
  runs: 5,
  batRuns: 4,
  extraRuns: 1,
  extraType: 'noball',
  isLegal: false,
  isWicket: false,
  wicketType: null,
};

const bye: DeliveryOutcome = {
  runs: 1,
  batRuns: 0,
  extraRuns: 1,
  extraType: 'bye',
  isLegal: true,
  isWicket: false,
  wicketType: null,
};

const legBye: DeliveryOutcome = {
  runs: 1,
  batRuns: 0,
  extraRuns: 1,
  extraType: 'legbye',
  isLegal: true,
  isWicket: false,
  wicketType: null,
};

const wicket: DeliveryOutcome = {
  ...dot,
  isWicket: true,
  wicketType: 'bowled',
};

/** Applies a sequence of outcomes and returns the final state + last flags. */
function play(
  start: MatchState,
  outcomes: DeliveryOutcome[],
): { state: MatchState; flags: ApplyFlags | null } {
  let state = start;
  let flags: ApplyFlags | null = null;
  for (const outcome of outcomes) {
    const result = applyBall(state, outcome);
    state = result.nextState;
    flags = result.flags;
  }
  return { state, flags };
}

describe('cricket rules engine (applyBall)', () => {
  it('starts a fresh match at 0/0 in innings 1 with Mumbai batting', () => {
    const state = createFreshState();
    expect(state.innings).toBe(1);
    expect(state.battingTeam).toBe(TEAM_A.name);
    expect(state.bowlingTeam).toBe(TEAM_B.name);
    expect(scoreOf(state)).toEqual({
      runs: 0,
      wickets: 0,
      overs: '0.0',
      legalBalls: 0,
      runRate: 0,
    });
    expect(predictionWindow(state)).toEqual({ open: true, innings: 1, over: 0 });
  });

  it('scores legal runs and rotates strike on odd runs', () => {
    const state = createFreshState();
    const first = applyBall(state, runs(1));
    expect(first.ball.runs).toBe(1);
    expect(first.ball.isLegal).toBe(true);
    expect(first.nextState.runs).toBe(1);
    expect(first.nextState.legalBalls).toBe(1);
    expect(first.nextState.deliveriesInOver).toBe(1);
    expect(first.nextState.striker).toBe(state.nonStriker);
    expect(first.nextState.nonStriker).toBe(state.striker);
    expect(first.nextState.batters[state.striker]).toMatchObject({ runs: 1, balls: 1 });
    expect(first.nextState.bowlerStats[state.bowler]).toMatchObject({ balls: 1, runs: 1 });
    expect(first.flags).toEqual({
      overCompleted: false,
      inningsEnded: false,
      matchEnded: false,
      cycleCompleted: false,
    });

    const second = applyBall(first.nextState, runs(4));
    expect(second.nextState.striker).toBe(first.nextState.striker); // even runs keep strike
    expect(second.ball.score).toMatchObject({ runs: 5, wickets: 0, overs: '0.2' });
    expect(second.nextState.teamStats.fours).toBe(1);
  });

  it('wide adds a run without a legal ball, keeps strike and counts as a delivery in the over', () => {
    const state = createFreshState();
    const { nextState, ball, flags } = applyBall(state, wide);
    expect(ball.extraType).toBe('wide');
    expect(ball.isLegal).toBe(false);
    expect(ball.runs).toBe(1);
    expect(ball.ballInOver).toBe(1);
    expect(nextState.runs).toBe(1);
    expect(nextState.legalBalls).toBe(0);
    expect(nextState.deliveriesInOver).toBe(1);
    expect(nextState.striker).toBe(state.striker);
    expect(nextState.nonStriker).toBe(state.nonStriker);
    expect(nextState.batters[state.striker]).toMatchObject({ runs: 0, balls: 0 }); // wides are not balls faced
    expect(nextState.bowlerStats[state.bowler]).toMatchObject({ balls: 0, runs: 1 });
    expect(nextState.teamStats.extras).toBe(1);
    expect(nextState.teamStats.dots).toBe(0);
    expect(ball.score.overs).toBe('0.0');
    expect(ball.score.runRate).toBe(0);
    expect(flags.overCompleted).toBe(false);
  });

  it('no-ball with four bat runs = 5 runs, no legal ball, batter credited with a four and a ball faced', () => {
    const state = createFreshState();
    const { nextState, ball } = applyBall(state, noBallFour);
    expect(ball).toMatchObject({ runs: 5, batRuns: 4, extraRuns: 1, extraType: 'noball', isLegal: false });
    expect(nextState.runs).toBe(5);
    expect(nextState.legalBalls).toBe(0);
    expect(nextState.deliveriesInOver).toBe(1);
    expect(nextState.striker).toBe(state.striker); // bat runs 4 is even
    expect(nextState.batters[state.striker]).toMatchObject({ runs: 4, balls: 1, fours: 1 });
    expect(nextState.bowlerStats[state.bowler]).toMatchObject({ balls: 0, runs: 5 });
    expect(nextState.teamStats).toMatchObject({ fours: 1, extras: 1, dots: 0 });
  });

  it('byes and leg-byes are legal balls, add extras only, and do not charge the bowler', () => {
    const state = createFreshState();
    const b = applyBall(state, bye);
    expect(b.nextState.legalBalls).toBe(1);
    expect(b.nextState.runs).toBe(1);
    expect(b.nextState.teamStats.extras).toBe(1);
    expect(b.nextState.bowlerStats[state.bowler]).toMatchObject({ balls: 1, runs: 0 });
    expect(b.nextState.batters[state.striker]).toMatchObject({ runs: 0, balls: 1 });
    expect(b.nextState.striker).toBe(state.nonStriker); // one bye = batters crossed
    expect(b.nextState.teamStats.dots).toBe(0); // bye is not a dot ball for the bowler

    const lb = applyBall(b.nextState, legBye);
    expect(lb.nextState.runs).toBe(2);
    expect(lb.nextState.legalBalls).toBe(2);
    expect(lb.nextState.teamStats.extras).toBe(2);
    expect(lb.nextState.bowlerStats[state.bowler]).toMatchObject({ balls: 2, runs: 0 });
  });

  it('completes an over after six legal balls: swaps strike, resets over counters, rotates bowler', () => {
    const start = createFreshState();
    let state = start;
    for (let i = 0; i < 5; i += 1) {
      const r = applyBall(state, dot);
      expect(r.flags.overCompleted).toBe(false);
      state = r.nextState;
    }
    const sixth = applyBall(state, dot);
    expect(sixth.flags.overCompleted).toBe(true);
    expect(sixth.ball.ballInOver).toBe(6);
    expect(sixth.ball.legalBallNo).toBe(6);
    expect(sixth.nextState.legalBalls).toBe(6);
    expect(sixth.nextState.deliveriesInOver).toBe(0);
    expect(sixth.nextState.striker).toBe(start.nonStriker); // end-of-over swap
    expect(sixth.nextState.nonStriker).toBe(start.striker);
    expect(sixth.nextState.bowler).toBe(start.bowlers[1]);
    expect(sixth.nextState.bowlerStats[start.bowlers[1]]).toEqual({ balls: 0, runs: 0, wickets: 0 });
    expect(sixth.ball.score.overs).toBe('1.0');
    // A wide does not complete the over; it only increments deliveriesInOver.
    const withWide = applyBall(start, wide);
    const fourDots = play(withWide.nextState, [dot, dot, dot, dot]);
    const sixthDelivery = applyBall(fourDots.state, dot);
    expect(sixthDelivery.flags.overCompleted).toBe(false); // 4 dots + 1 wide + dot = 5 legal balls
    expect(sixthDelivery.nextState.deliveriesInOver).toBe(6);
    expect(sixthDelivery.nextState.legalBalls).toBe(5);
    expect(sixthDelivery.nextState.bowler).toBe(start.bowler); // still the same over
    const nextLegal = applyBall(sixthDelivery.nextState, dot);
    expect(nextLegal.flags.overCompleted).toBe(true);
    expect(nextLegal.nextState.legalBalls).toBe(6);
    expect(nextLegal.nextState.deliveriesInOver).toBe(0);
    expect(nextLegal.ball.ballInOver).toBe(7); // delivery count within the over includes the wide
  });

  it('wicket on a legal ball: marks batter out, credits bowler, brings next batter on strike', () => {
    const start = createFreshState();
    const { nextState, ball, flags, inningsFacts } = applyBall(start, wicket);
    expect(ball).toMatchObject({ isWicket: true, wicketType: 'bowled', dismissed: start.striker, runs: 0 });
    expect(nextState.wickets).toBe(1);
    expect(nextState.runs).toBe(0);
    expect(nextState.lastWicket).toBe(`${start.striker} bowled b ${start.bowler}`);
    expect(nextState.batters[start.striker].out).toBe(true);
    expect(nextState.batters[start.striker].balls).toBe(1);
    expect(nextState.striker).toBe(start.order[2]);
    expect(nextState.nonStriker).toBe(start.nonStriker);
    expect(nextState.nextBatterIdx).toBe(3);
    expect(nextState.bowlerStats[start.bowler]).toMatchObject({ wickets: 1, balls: 1 });
    expect(flags.inningsEnded).toBe(false);
    expect(inningsFacts).toBeNull();
  });

  it('rejects unsupported deliveries (wicket on an illegal ball, wicket with runs, stats mismatch)', () => {
    const state = createFreshState();
    expect(() => applyBall(state, { ...wicket, isLegal: false })).toThrow(/legal-ball/i);
    expect(() => applyBall(state, { ...wicket, runs: 1, batRuns: 1 })).toThrow(/runs/i);
    expect(() => applyBall(state, { ...runs(2), batRuns: 1 })).toThrow(/batRuns/i);
  });

  it('all out ends the innings and starts the chase with target = first-innings runs + 1', () => {
    let state = createInningsState(1, null);
    let lastFlags: ApplyFlags | null = null;
    let lastFacts: ReturnType<typeof applyBall>['inningsFacts'] = null;
    for (let i = 0; i < 10; i += 1) {
      const result = applyBall(state, wicket);
      state = result.nextState;
      lastFlags = result.flags;
      lastFacts = result.inningsFacts;
    }
    expect(lastFlags).toMatchObject({
      inningsEnded: true,
      matchEnded: false,
      cycleCompleted: false,
    });
    expect(lastFacts).not.toBeNull();
    expect(lastFacts?.result).toBe('innings_break');
    expect(lastFacts?.wickets).toBe(10);
    expect(state.innings).toBe(2);
    expect(state.battingTeam).toBe(TEAM_B.name);
    expect(state.bowlingTeam).toBe(TEAM_A.name);
    expect(state.target).toBe(1);
    expect(state.runs).toBe(0);
    expect(state.wickets).toBe(0);
    expect(state.legalBalls).toBe(0);
    expect(state.firstInnings).toEqual({
      team: TEAM_A.name,
      runs: 0,
      wickets: 10,
      legalBalls: 10,
    });
    expect(predictionWindow(state)).toEqual({ open: true, innings: 2, over: 0 });
  });

  it('ends innings 1 after 20 overs and opens the chase', () => {
    const start = createFreshState();
    start.legalBalls = 114;
    start.deliveriesInOver = 0;
    start.runs = 50;
    start.target = null;
    // 6 more legal dots -> 120 legal balls. Rebuild stats keyed to the current bowler.
    const result = play(start, [dot, dot, dot, dot, dot, dot]);
    // The first dot of this loop was the 115th ball; the sixth ends the 120th ball (over 20).
    expect(result.flags?.inningsEnded).toBe(true);
    expect(result.state.innings).toBe(2);
    expect(result.state.target).toBe(51);
    expect(result.state.firstInnings).toMatchObject({
      runs: 50,
      legalBalls: 120,
      wickets: 0,
    });
  });

  it('chasing side reaches the target mid-over -> match ends and a fresh cycle starts immediately', () => {
    let state = createInningsState(2, {
      team: TEAM_A.name,
      runs: 10,
      wickets: 2,
      legalBalls: 12,
    });
    expect(state.target).toBe(11);
    const first = applyBall(state, runs(6));
    state = first.nextState;
    expect(first.flags.matchEnded).toBe(false);
    expect(state.innings).toBe(2);
    const second = applyBall(state, runs(5));
    expect(second.flags).toMatchObject({
      inningsEnded: true,
      matchEnded: true,
      cycleCompleted: true,
    });
    expect(second.ball.score).toMatchObject({ runs: 11 });
    expect(second.inningsFacts).toMatchObject({
      innings: 2,
      result: 'chased',
      runs: 11,
      target: 11,
    });
    expect(second.inningsFacts?.resultText).toContain('won by');
    expect(second.nextState.innings).toBe(1);
    expect(second.nextState.runs).toBe(0);
    expect(second.nextState.wickets).toBe(0);
    expect(second.nextState.target).toBeNull();
    expect(second.nextState.firstInnings).toBeNull();
    expect(predictionWindow(second.nextState)).toEqual({ open: true, innings: 1, over: 0 });
  });

  it('detects a tie when the chase ends exactly one run short of the target', () => {
    const state = createInningsState(2, {
      team: TEAM_A.name,
      runs: 5,
      wickets: 3,
      legalBalls: 60,
    });
    // 5 runs to tie (target 6); place at 119 legal balls and 4 runs already.
    const nearEnd: MatchState = {
      ...state,
      runs: 4,
      legalBalls: 119,
      deliveriesInOver: 5,
    };
    // make stats consistent enough for applyBall (it only indexes known players)
    const result = applyBall(nearEnd, runs(1));
    expect(result.flags.inningsEnded).toBe(true);
    expect(result.flags.matchEnded).toBe(true);
    expect(result.inningsFacts?.result).toBe('tied');
    expect(result.inningsFacts?.resultText).toBe('Match tied');
    expect(result.nextState.innings).toBe(1);
  });

  it('detects a defended total when the chase falls short at 20 overs', () => {
    const state = createInningsState(2, {
      team: TEAM_A.name,
      runs: 5,
      wickets: 3,
      legalBalls: 60,
    });
    const nearEnd: MatchState = {
      ...state,
      runs: 1,
      legalBalls: 119,
      deliveriesInOver: 5,
    };
    const result = applyBall(nearEnd, dot);
    expect(result.flags).toMatchObject({ inningsEnded: true, matchEnded: true, cycleCompleted: true });
    expect(result.inningsFacts?.result).toBe('defended');
    expect(result.inningsFacts?.resultText).toBe(`${TEAM_A.name} won by 4 runs`); // Mumbai defended in the field
    expect(result.nextState.innings).toBe(1);
    expect(result.nextState.runs).toBe(0);
  });

  it('does not mutate the input state', () => {
    const state = createFreshState();
    const snapshot = structuredClone(state);
    applyBall(state, runs(4));
    applyBall(state, wicket);
    expect(state).toEqual(snapshot);
  });
});

describe('prediction window', () => {
  it('opens innings 1 over 0 before any delivery', () => {
    expect(predictionWindow(createFreshState())).toEqual({ open: true, innings: 1, over: 0 });
  });

  it('opens the next over while the current over is in progress', () => {
    expect(predictionWindow({ innings: 1, legalBalls: 0, deliveriesInOver: 1 })).toEqual({
      open: true,
      innings: 1,
      over: 1,
    });
    expect(predictionWindow({ innings: 1, legalBalls: 5, deliveriesInOver: 5 })).toEqual({
      open: true,
      innings: 1,
      over: 1,
    });
  });

  it('opens the current over at over start (deliveriesInOver = 0)', () => {
    expect(predictionWindow({ innings: 1, legalBalls: 6, deliveriesInOver: 0 })).toEqual({
      open: true,
      innings: 1,
      over: 1,
    });
    expect(predictionWindow({ innings: 2, legalBalls: 30, deliveriesInOver: 0 })).toEqual({
      open: true,
      innings: 2,
      over: 5,
    });
  });

  it('switches to innings 2 over 0 during the last over of innings 1', () => {
    expect(predictionWindow({ innings: 1, legalBalls: 114, deliveriesInOver: 0 })).toEqual({
      open: true,
      innings: 1,
      over: 19,
    });
    expect(predictionWindow({ innings: 1, legalBalls: 115, deliveriesInOver: 1 })).toEqual({
      open: true,
      innings: 2,
      over: 0,
    });
    expect(predictionWindow({ innings: 1, legalBalls: 119, deliveriesInOver: 5 })).toEqual({
      open: true,
      innings: 2,
      over: 0,
    });
  });

  it('locks after the final over of the chase begins (until the cycle resets)', () => {
    expect(predictionWindow({ innings: 2, legalBalls: 114, deliveriesInOver: 0 })).toEqual({
      open: true,
      innings: 2,
      over: 19,
    });
    expect(predictionWindow({ innings: 2, legalBalls: 114, deliveriesInOver: 1 })).toEqual({
      open: false,
      innings: null,
      over: null,
    });
    expect(predictionWindow({ innings: 2, legalBalls: 119, deliveriesInOver: 5 })).toEqual({
      open: false,
      innings: null,
      over: null,
    });
  });
});

describe('scoring rules and buckets', () => {
  it('maps over runs to buckets at the documented boundaries', () => {
    const cases: Array<[number, Bucket]> = [
      [0, '0-5'],
      [5, '0-5'],
      [6, '6-10'],
      [10, '6-10'],
      [11, '11+'],
      [36, '11+'],
    ];
    for (const [runsScored, bucket] of cases) {
      expect(bucketForRuns(runsScored)).toBe(bucket);
    }
  });

  it('awards 10 for exact, 3 for adjacent, 0 otherwise (including 0-5 vs 11+)', () => {
    for (const predicted of BUCKETS) {
      for (const actual of BUCKETS) {
        const expected = predicted === actual ? 10 : predicted === '0-5' && actual === '11+' ? 0 : predicted === '11+' && actual === '0-5' ? 0 : 3;
        expect(pointsForPrediction(predicted, actual)).toBe(expected);
      }
    }
    expect(pointsForPrediction('6-10', '6-10')).toBe(10);
    expect(pointsForPrediction('0-5', '11+')).toBe(0);
    expect(pointsForPrediction('11+', '0-5')).toBe(0);
  });

  it('computes the chase situation from state', () => {
    const chasing: MatchState = {
      ...createInningsState(2, { team: TEAM_A.name, runs: 150, wickets: 6, legalBalls: 120 }),
      runs: 100,
      wickets: 4,
      legalBalls: 90,
    };
    expect(matchSituation(chasing)).toEqual({
      target: 151,
      runsNeeded: 51,
      ballsRemaining: 30,
      requiredRate: 10.2,
    });
    const first = createFreshState();
    expect(matchSituation(first)).toEqual({
      target: null,
      runsNeeded: null,
      ballsRemaining: 120,
      requiredRate: null,
    });
  });
});

describe('simulator (weighted outcomes, seeded)', () => {
  it('is deterministic for a fixed seed', () => {
    const a = createSeededRng(42);
    const b = createSeededRng(42);
    const seqA = Array.from({ length: 10 }, () => a());
    const seqB = Array.from({ length: 10 }, () => b());
    expect(seqA).toEqual(seqB);
    expect(seqA.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(new Set(seqA).size).toBeGreaterThan(1);
  });

  it('produces only valid deliveries that follow the rules and completes a full cycle', () => {
    const rng = createSeededRng(20261226);
    let state = createFreshState();
    let deliveries = 0;
    let cycles = 0;
    let totalRuns = 0;
    let wicketsThisInnings = 0;
    let lastInnings = 1;

    while (cycles < 2 && deliveries < 4000) {
      const outcome = nextOutcome(state, rng);
      expect(outcome.runs).toBe(outcome.batRuns + outcome.extraRuns);
      expect(outcome.runs).toBeGreaterThanOrEqual(0);
      if (outcome.extraType === 'wide' || outcome.extraType === 'noball') {
        expect(outcome.isLegal).toBe(false);
      } else {
        expect(outcome.isLegal).toBe(true);
      }
      if (outcome.isWicket) {
        expect(outcome.isLegal).toBe(true);
        expect(outcome.runs).toBe(0);
        expect(outcome.wicketType).not.toBeNull();
      }
      const before = state;
      const result = applyBall(state, outcome);
      deliveries += 1;
      totalRuns += outcome.runs;

      if (result.flags.inningsEnded) {
        // Innings summary sanity
        expect(result.inningsFacts).not.toBeNull();
        expect(result.inningsFacts?.runs).toBe(state.runs + outcome.runs);
        expect(result.inningsFacts?.wickets).toBe(state.wickets + (outcome.isWicket ? 1 : 0));
        if (state.innings === 1) {
          expect(result.nextState.innings).toBe(2);
          expect(result.nextState.target).toBe(result.nextState.firstInnings!.runs + 1);
          expect(result.flags.matchEnded).toBe(false);
        } else {
          expect(result.flags.matchEnded).toBe(true);
          expect(result.flags.cycleCompleted).toBe(true);
          expect(result.nextState.innings).toBe(1);
          expect(result.nextState.runs).toBe(0);
          cycles += 1;
          if (cycles < 2) {
            // reset per-innings trackers for the next cycle
            lastInnings = 1;
            wicketsThisInnings = 0;
          }
        }
      } else {
        expect(result.nextState.innings).toBe(state.innings);
        expect(result.nextState.wickets).toBeLessThan(10);
        expect(result.nextState.legalBalls).toBeLessThanOrEqual(120);
        expect(result.nextState.runs).toBe(state.runs + outcome.runs);
        expect(result.nextState.wickets).toBe(state.wickets + (outcome.isWicket ? 1 : 0));
        expect(result.nextState.legalBalls).toBe(state.legalBalls + (outcome.isLegal ? 1 : 0));
        const legalAfter = state.legalBalls + (outcome.isLegal ? 1 : 0);
        if (outcome.isLegal && legalAfter % 6 === 0) {
          // every 6th legal ball completes the over (independent of wides/no-balls)
          expect(result.flags.overCompleted).toBe(true);
          if (!result.flags.inningsEnded) expect(result.nextState.deliveriesInOver).toBe(0);
        } else {
          expect(result.flags.overCompleted).toBe(false);
        }
        if (!outcome.isLegal) {
          // wides / no-balls never advance legal balls or complete the over
          expect(result.flags.overCompleted).toBe(false);
          expect(result.nextState.legalBalls).toBe(state.legalBalls);
        }
      }
      if (result.flags.inningsEnded) wicketsThisInnings = 0;
      void lastInnings;
      void wicketsThisInnings;
      void totalRuns;
      state = result.nextState;
    }

    expect(cycles).toBe(2);
    expect(deliveries).toBeLessThan(4000);
  });
});
