import type { DeliveryOutcome, MatchState, WicketType } from './cricket';

type OutcomeKind =
  | 'dot'
  | 'one'
  | 'two'
  | 'three'
  | 'four'
  | 'six'
  | 'wide'
  | 'noball'
  | 'noballFour'
  | 'bye'
  | 'legbye'
  | 'wicket';

type Phase = 'powerplay' | 'middle' | 'death';

const WEIGHTS: Record<Phase, Record<OutcomeKind, number>> = {
  powerplay: {
    dot: 0.30,
    one: 0.30,
    two: 0.11,
    three: 0.02,
    four: 0.14,
    six: 0.05,
    wide: 0.035,
    noball: 0.01,
    noballFour: 0.005,
    bye: 0.008,
    legbye: 0.007,
    wicket: 0.035,
  },
  middle: {
    dot: 0.31,
    one: 0.31,
    two: 0.12,
    three: 0.02,
    four: 0.115,
    six: 0.05,
    wide: 0.03,
    noball: 0.008,
    noballFour: 0.004,
    bye: 0.008,
    legbye: 0.007,
    wicket: 0.038,
  },
  death: {
    dot: 0.24,
    one: 0.29,
    two: 0.12,
    three: 0.015,
    four: 0.15,
    six: 0.085,
    wide: 0.04,
    noball: 0.012,
    noballFour: 0.008,
    bye: 0.006,
    legbye: 0.006,
    wicket: 0.048,
  },
};

const WICKET_TYPES: WicketType[] = ['bowled', 'caught', 'caught', 'caught', 'lbw', 'stumped'];

function legalRuns(runs: number): DeliveryOutcome {
  return {
    runs,
    batRuns: runs,
    extraRuns: 0,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
  };
}

function toOutcome(kind: OutcomeKind, rng: () => number): DeliveryOutcome {
  switch (kind) {
    case 'dot':
      return legalRuns(0);
    case 'one':
      return legalRuns(1);
    case 'two':
      return legalRuns(2);
    case 'three':
      return legalRuns(3);
    case 'four':
      return legalRuns(4);
    case 'six':
      return legalRuns(6);
    case 'wide':
      return {
        runs: 1,
        batRuns: 0,
        extraRuns: 1,
        extraType: 'wide',
        isLegal: false,
        isWicket: false,
        wicketType: null,
      };
    case 'noball':
      return {
        runs: 1,
        batRuns: 0,
        extraRuns: 1,
        extraType: 'noball',
        isLegal: false,
        isWicket: false,
        wicketType: null,
      };
    case 'noballFour':
      return {
        runs: 5,
        batRuns: 4,
        extraRuns: 1,
        extraType: 'noball',
        isLegal: false,
        isWicket: false,
        wicketType: null,
      };
    case 'bye':
      return {
        runs: 1,
        batRuns: 0,
        extraRuns: 1,
        extraType: 'bye',
        isLegal: true,
        isWicket: false,
        wicketType: null,
      };
    case 'legbye':
      return {
        runs: 1,
        batRuns: 0,
        extraRuns: 1,
        extraType: 'legbye',
        isLegal: true,
        isWicket: false,
        wicketType: null,
      };
    case 'wicket': {
      const idx = Math.min(WICKET_TYPES.length - 1, Math.floor(rng() * WICKET_TYPES.length));
      return {
        runs: 0,
        batRuns: 0,
        extraRuns: 0,
        extraType: null,
        isLegal: true,
        isWicket: true,
        wicketType: WICKET_TYPES[idx],
      };
    }
  }
}

function phaseFor(over: number): Phase {
  if (over < 6) return 'powerplay';
  if (over >= 16) return 'death';
  return 'middle';
}

/**
 * Picks the next delivery outcome from phase-aware weights.
 * Pure and injectable: pass a seeded rng for deterministic simulations and tests.
 */
export function nextOutcome(state: MatchState, rng: () => number = Math.random): DeliveryOutcome {
  const over = Math.floor(state.legalBalls / 6);
  const weights = WEIGHTS[phaseFor(over)];
  const kinds = Object.keys(weights) as OutcomeKind[];
  let total = 0;
  for (const kind of kinds) total += weights[kind];

  let roll = rng() * total;
  for (const kind of kinds) {
    roll -= weights[kind];
    if (roll < 0) return toOutcome(kind, rng);
  }
  return legalRuns(0);
}

/** Small deterministic PRNG (mulberry32) for scripts, tests and reproducible demos. */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
