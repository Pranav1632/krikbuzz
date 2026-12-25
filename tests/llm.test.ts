import { afterEach, describe, expect, it } from 'vitest';
import type { InningsFacts } from '@/server/domain/cricket';
import type { WireBall } from '@/server/services/ballMapper';
import type { LlmProvider } from '@/server/llm/types';
import { MockProvider } from '@/server/llm/mock';
import { getLlmProvider, resetLlmProvider } from '@/server/llm/provider';
import { fallbackSummary } from '@/server/llm/templates';
import {
  allowedNumbersForBall,
  allowedNumbersForFacts,
  fallbackCommentary,
  formatNumber,
  isGroundedText,
  numberSetFromValues,
} from '@/server/llm/validators';
import { checkBlocklist } from '@/server/services/moderation';
import { CANONICAL_REFUSAL } from '@/server/services/askService';

function makeBall(overrides: Partial<WireBall> = {}): WireBall {
  return {
    type: 'ball',
    seq: 8,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 3,
    legalBallNo: 9,
    runs: 1,
    batRuns: 1,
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
    ...overrides,
  };
}

const SAMPLE_FACTS: InningsFacts = {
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

describe('grounding guardrail (isGroundedText)', () => {
  const allowed = new Set(['20', '6', '168']);

  it('accepts short copy whose numeric tokens all appear in the facts', () => {
    expect(isGroundedText('Mumbai Mavericks posted 168/6 in 20 overs.', allowed, { maxLength: 380 })).toBe(true);
    expect(isGroundedText('No numbers at all in this line.', allowed, { maxLength: 140 })).toBe(true);
  });

  it('rejects any invented or mismatched numeric token', () => {
    // "169" is not in the allowed set even though it looks close to 168.
    expect(isGroundedText('Mumbai Mavericks posted 169/6 in 20 overs.', allowed, { maxLength: 380 })).toBe(false);
    expect(isGroundedText('Strike rate is 156.09', allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText('They need 21 off 6', allowed, { maxLength: 140 })).toBe(false);
    // A decimal token requires the exact decimal to be allowed, not just its integer part.
    expect(isGroundedText('Run rate 8.4', new Set(['8']), { maxLength: 140 })).toBe(false);
    expect(isGroundedText('Run rate 8.4', new Set(['8.4']), { maxLength: 140 })).toBe(true);
  });

  it('rejects URLs, markup, code fences, empty strings and over-long output', () => {
    expect(isGroundedText('See https://example.com for 20 runs', allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText('Visit www.example.com', allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText('<b>168</b> runs', allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText('```168```', allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText('   ', allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText(null, allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText(42, allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText('x'.repeat(141), allowed, { maxLength: 140 })).toBe(false);
    expect(isGroundedText('line one\nline two', allowed, { maxLength: 140 })).toBe(false);
    expect(
      isGroundedText('line one\nline two', allowed, { maxLength: 140, allowNewlines: true }),
    ).toBe(true);
  });
});

describe('number extraction + formatting', () => {
  it('extracts integer and decimal tokens from nested facts', () => {
    const set = numberSetFromValues([
      { overs: '12.4', runs: 99, nested: ['20.0', { rr: 7.11 }], flag: true, note: null },
    ]);
    expect(set.has('12.4')).toBe(true);
    expect(set.has('99')).toBe(true);
    expect(set.has('20.0')).toBe(true);
    expect(set.has('20')).toBe(true); // "20.0" also permits the integer "20"
    expect(set.has('7.11')).toBe(true);
    expect(set.has('true')).toBe(false);
  });

  it('formats numbers with at most 2 decimals and integers without decimals', () => {
    expect(formatNumber(20)).toBe('20');
    expect(formatNumber(7.1)).toBe('7.1');
    expect(formatNumber(8.333333)).toBe('8.33');
    expect(formatNumber(0)).toBe('0');
  });

  it('allowedNumbersForBall includes the ball fields and display over but nothing invented', () => {
    const ball = makeBall({ seq: 22, over: 3, ballInOver: 1, runs: 4, batRuns: 4, score: { runs: 68, wickets: 2, overs: '3.1', legalBalls: 19, runRate: 21.47 } });
    const set = allowedNumbersForBall(ball);
    for (const expected of ['22', '3', '4', '1', '68', '2', '21.47', '19']) {
      expect(set.has(expected), `expected ${expected} in allowed numbers`).toBe(true);
    }
    expect(set.has('4')).toBe(true); // display over = over + 1 = 4
    expect(set.has('999')).toBe(false);
  });

  it('allowedNumbersForFacts collects every number in the facts object', () => {
    const set = allowedNumbersForFacts(SAMPLE_FACTS);
    for (const expected of ['168', '6', '120', '20.0', '20', '8.4', '64', '41', '7', '2', '15', '9']) {
      expect(set.has(expected), `expected ${expected}`).toBe(true);
    }
    expect(set.has('65')).toBe(false);
    expect(set.has('3')).toBe(true); // topBowler.wickets
  });
});

describe('fallback commentary templates', () => {
  const cases: Array<{ name: string; ball: Partial<WireBall>; contains: string[] }> = [
    { name: 'caught', ball: { isWicket: true, wicketType: 'caught', runs: 0, batRuns: 0, score: { runs: 45, wickets: 2, overs: '1.3', legalBalls: 9, runRate: 30 } }, contains: ['Wicket!', 'Arjun Sharma', 'caught', 'Imran Qureshi', '45/2'] },
    { name: 'lbw', ball: { isWicket: true, wicketType: 'lbw', runs: 0, batRuns: 0 }, contains: ['trapped lbw', 'Arjun Sharma'] },
    { name: 'stumped', ball: { isWicket: true, wicketType: 'stumped', runs: 0, batRuns: 0 }, contains: ['stumped', 'Arjun Sharma'] },
    { name: 'bowled default', ball: { isWicket: true, wicketType: 'bowled', runs: 0, batRuns: 0 }, contains: ['bowled', 'Arjun Sharma'] },
    { name: 'wide', ball: { extraType: 'wide', runs: 1, batRuns: 0, extraRuns: 1, isLegal: false }, contains: ['Wide', 'Imran Qureshi'] },
    { name: 'noball', ball: { extraType: 'noball', runs: 1, batRuns: 0, extraRuns: 1, isLegal: false }, contains: ['No-ball', 'Imran Qureshi'] },
    { name: 'noball + four', ball: { extraType: 'noball', runs: 5, batRuns: 4, extraRuns: 1, isLegal: false }, contains: ['No-ball and four', 'Arjun Sharma'] },
    { name: 'bye', ball: { extraType: 'bye', runs: 1, batRuns: 0, extraRuns: 1, isLegal: true }, contains: ['Bye'] },
    { name: 'legbye', ball: { extraType: 'legbye', runs: 1, batRuns: 0, extraRuns: 1, isLegal: true }, contains: ['Leg bye'] },
    { name: 'six', ball: { runs: 6, batRuns: 6 }, contains: ['SIX!', 'Arjun Sharma', 'Imran Qureshi'] },
    { name: 'four', ball: { runs: 4, batRuns: 4 }, contains: ['FOUR!'] },
    { name: 'dot', ball: { runs: 0, batRuns: 0 }, contains: ['Dot ball'] },
    { name: 'single', ball: { runs: 1, batRuns: 1 }, contains: ['single'] },
    { name: 'two', ball: { runs: 2, batRuns: 2 }, contains: ['two'] },
    { name: 'three', ball: { runs: 3, batRuns: 3 }, contains: ['three'] },
  ];

  for (const { name, ball, contains } of cases) {
    it(`produces one grounded line for ${name}`, () => {
      const wire = makeBall(ball);
      const line = fallbackCommentary(wire);
      expect(line).not.toMatch(/[\r\n]/);
      expect(line.length).toBeLessThanOrEqual(140);
      for (const snippet of contains) expect(line).toContain(snippet);
      expect(isGroundedText(line, allowedNumbersForBall(wire), { maxLength: 140 })).toBe(true);
    });
  }

  it('never mentions numbers outside the ball data', () => {
    const wire = makeBall({ isWicket: true, wicketType: 'caught', runs: 0, batRuns: 0, score: { runs: 45, wickets: 2, overs: '1.3', legalBalls: 9, runRate: 30 } });
    const line = fallbackCommentary(wire);
    const numbers = line.match(/\d+(?:\.\d+)?/g) ?? [];
    expect(numbers.length).toBeGreaterThan(0);
    for (const token of numbers) {
      expect(['45', '2']).toContain(token);
    }
  });
});

describe('fallback summary templates', () => {
  it('builds a grounded first-innings summary and exactly 3 highlights', () => {
    const out = fallbackSummary(SAMPLE_FACTS);
    expect(out.summary).toContain('Mumbai Mavericks posted 168/6 in 20.0 overs at 8.4 an over.');
    expect(out.summary).toContain('Arjun Sharma top-scored with 64 off 41 balls.');
    expect(out.summary.length).toBeLessThanOrEqual(380);
    expect(out.highlights).toHaveLength(3);
    const allowed = allowedNumbersForFacts(SAMPLE_FACTS);
    expect(isGroundedText(out.summary, allowed, { maxLength: 380 })).toBe(true);
    for (const highlight of out.highlights) {
      expect(isGroundedText(highlight, allowed, { maxLength: 200 })).toBe(true);
    }
    expect(out.highlights[0]).toContain('Top score: Arjun Sharma 64');
    expect(out.highlights[1]).toContain('Best bowling: Imran Qureshi 3/31');
    expect(out.highlights[2]).toContain('Boundaries: 15 fours and 6 sixes, 9 extras');
  });

  it('builds a grounded chase summary including the result text', () => {
    const chase: InningsFacts = {
      innings: 2,
      battingTeam: 'Chennai Chargers',
      bowlingTeam: 'Mumbai Mavericks',
      runs: 162,
      wickets: 9,
      legalBalls: 120,
      overs: '20.0',
      runRate: 8.1,
      target: 169,
      firstInningsRuns: 168,
      topBatter: { name: 'Rohan Mehta', runs: 58, balls: 45, fours: 5, sixes: 1, out: true },
      topBowler: { name: 'Zaid Khan', balls: 24, runs: 28, wickets: 4 },
      fours: 12,
      sixes: 4,
      extras: 7,
      dots: 39,
      result: 'defended',
      resultText: 'Mumbai Mavericks won by 7 runs',
    };
    const out = fallbackSummary(chase);
    expect(out.summary).toContain('Chennai Chargers made 162/9 in 20.0 overs chasing 169.');
    expect(out.summary).toContain('Mumbai Mavericks won by 7 runs.');
    expect(out.highlights).toHaveLength(3);
    expect(out.highlights[2]).toBe('Mumbai Mavericks won by 7 runs');
    const allowed = allowedNumbersForFacts(chase);
    expect(isGroundedText(out.summary, allowed, { maxLength: 380 })).toBe(true);
    for (const highlight of out.highlights) {
      expect(isGroundedText(highlight, allowed, { maxLength: 200 })).toBe(true);
    }
  });

  it('still returns 3 highlights when top batter and bowler are missing and there is no result', () => {
    const bare: InningsFacts = {
      ...SAMPLE_FACTS,
      topBatter: null,
      topBowler: null,
      resultText: null,
      innings: 2,
      target: 169,
    };
    const out = fallbackSummary(bare);
    expect(out.highlights).toHaveLength(3);
    expect(out.highlights[0]).toContain('Boundaries:');
    expect(out.summary).not.toContain('top-scored');
  });

  it('grounding would reject copy that adds a score not present in the facts', () => {
    const allowed = allowedNumbersForFacts(SAMPLE_FACTS);
    expect(
      isGroundedText('Arjun Sharma top-scored with 74 off 41 balls.', allowed, { maxLength: 380 }),
    ).toBe(false);
  });
});

describe('moderation Layer-1 blocklist', () => {
  const blocked: Array<[string, string]> = [
    ['you are an idiot', 'abuse'],
    ['shut up moron', 'abuse'],
    ['you are so stupid', 'abuse'],
    ['I will kill you', 'threat'],
    ['go die loser', 'threat'],
    ['madarchod umpire', 'hate'],
    ['what a chutiya shot', 'hate'],
    ['send nudes', 'sexual'],
    ['buy now free iphone at https://spam.example', 'spam'],
    ['visit www.spam.example', 'spam'],
    ['call me on 9876543210', 'spam'],
    ['mail me at scam@example.com', 'spam'],
    ['dm me for free money', 'spam'],
  ];

  for (const [text, category] of blocked) {
    it(`blocks "${text}" as ${category}`, () => {
      const verdict = checkBlocklist(text);
      expect(verdict.blocked).toBe(true);
      expect(verdict.category).toBe(category);
    });
  }

  it('normalizes common leetspeak before matching abuse words', () => {
    expect(checkBlocklist('you are an 1d10t').blocked).toBe(true);
    expect(checkBlocklist('shut up m0r0n').blocked).toBe(true);
    expect(checkBlocklist('k1ll y0urself').category).toBe('threat');
    // hyphens/dots inside a word are normalized to spaces.
    expect(checkBlocklist('you are an i.d.i.o.t').blocked).toBe(true);
  });

  const allowedBanter = [
    'What a terrible shot!',
    'The umpire is blind today, shocking decision.',
    'We are losing this, need 12 off 6.',
    'Rohit is a class act, what a knock!',
    'This bowling attack is trash today, no discipline.', // "is trash" without "you are" is banter
    'That was a stupid shot selection by the opener.',
    'Come on Chennai, finish this off!',
    'Arjun Sharma is on 64 off 41 — brilliant innings.',
  ];

  for (const text of allowedBanter) {
    it(`allows cricket banter: "${text}"`, () => {
      expect(checkBlocklist(text)).toMatchObject({ blocked: false, category: null });
    });
  }
});

describe('LLM provider selection + mock provider', () => {
  afterEach(() => {
    process.env.LLM_MODE = 'mock';
    process.env.GEMINI_API_KEY = '';
    delete (globalThis as Record<string, unknown>).__kbLlm;
    resetLlmProvider();
  });

  it('MockProvider is deterministic and delegates to the grounded templates', async () => {
    const provider = new MockProvider();
    expect(provider.kind).toBe('mock');
    const ball = makeBall({ runs: 6, batRuns: 6 });
    expect(await provider.generateCommentary({ ball })).toBe(fallbackCommentary(ball));
    expect(await provider.generateSummary({ facts: SAMPLE_FACTS })).toEqual(fallbackSummary(SAMPLE_FACTS));
    expect(await provider.moderateMessage({ text: 'anything' })).toEqual({ blocked: false, category: null });
    expect(await provider.classifyAsk()).toBeNull();
  });

  it('uses the mock provider in mock mode, and falls back to mock when a Gemini key is missing', () => {
    process.env.LLM_MODE = 'mock';
    process.env.GEMINI_API_KEY = '';
    const a = getLlmProvider();
    expect(a.kind).toBe('mock');

    // Even in gemini mode without a key, it must degrade to mock rather than crash.
    delete (globalThis as Record<string, unknown>).__kbLlm;
    process.env.LLM_MODE = 'gemini';
    process.env.GEMINI_API_KEY = '';
    const b = getLlmProvider();
    expect(b.kind).toBe('mock');
  });

  it('refusal text is a plain grounded sentence with no digits', () => {
    expect(CANONICAL_REFUSAL.length).toBeGreaterThan(10);
    expect(CANONICAL_REFUSAL).not.toMatch(/\d/);
    expect(isGroundedText(CANONICAL_REFUSAL, new Set(), { maxLength: 300 })).toBe(true);
  });
});

describe('LlmProvider type contract', () => {
  it('accepts a custom provider object implementing the interface', async () => {
    const custom: LlmProvider = {
      kind: 'mock',
      generateCommentary: async () => 'SIX! Arjun Sharma launches Imran Qureshi over the ropes.',
      generateSummary: async () => ({ summary: 's', highlights: ['a', 'b', 'c'] }),
      moderateMessage: async () => ({ blocked: true, category: 'abuse' }),
      classifyAsk: async () => ({ intent: 'score', answerable: true }),
    };
    expect((await custom.generateCommentary({ ball: makeBall() }))?.startsWith('SIX!')).toBe(true);
    expect((await custom.classifyAsk({ question: 'q', intents: [] }))?.intent).toBe('score');
  });
});
