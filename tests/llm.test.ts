import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InningsFacts } from '@/server/domain/cricket';
import type { WireBall } from '@/server/services/ballMapper';
import type { LlmProvider } from '@/server/llm/types';
import { MockProvider } from '@/server/llm/mock';
import { Plan2ApiProvider } from '@/server/llm/plan2api';
import {
  FallbackLlmProvider,
  createRapidRouterProvider,
  getLlmModelLabel,
  getLlmProvider,
  getMandatoryLlmProvider,
  resetLlmProvider,
} from '@/server/llm/provider';
import { setRuntimeLlmMode } from '@/server/runtimeControls';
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
    process.env.PLAN2API_KEY = '';
    delete process.env.PLAN2API_BASE_URL;
    delete process.env.PLAN2API_MODEL;
    delete process.env.PLAN2API_REASONING_EFFORT;
    delete process.env.PLAN2API_MAX_CONCURRENCY;
    process.env.RAPIDROUTER_API_KEY = '';
    delete process.env.RAPIDROUTER_BASE_URL;
    delete process.env.RAPIDROUTER_MODEL;
    delete process.env.RAPIDROUTER_REASONING_EFFORT;
    delete process.env.RAPIDROUTER_MAX_CONCURRENCY;
    delete (globalThis as Record<string, unknown>).__kbLlm;
    setRuntimeLlmMode(null);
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

  it('uses the mock provider in mock mode, and falls back to mock when a Plan2API key is missing', () => {
    process.env.LLM_MODE = 'mock';
    process.env.PLAN2API_KEY = '';
    const a = getLlmProvider();
    expect(a.kind).toBe('mock');

    // Even in plan2api mode without a key, it must degrade to mock rather than crash.
    delete (globalThis as Record<string, unknown>).__kbLlm;
    process.env.LLM_MODE = 'plan2api';
    process.env.PLAN2API_KEY = '';
    const b = getLlmProvider();
    expect(b.kind).toBe('mock');
  });

  it('selects Plan2ApiProvider when PLAN2API_KEY is present, with the documented defaults', () => {
    delete (globalThis as Record<string, unknown>).__kbLlm;
    process.env.LLM_MODE = 'plan2api';
    process.env.PLAN2API_KEY = 'test-plan2api-key';
    const provider = getLlmProvider();
    expect(provider.kind).toBe('plan2api');
    const p2a = provider as Plan2ApiProvider;
    expect(p2a.baseURL).toBe('https://api.plan2api.com/v1');
    expect(p2a.model).toBe('gemini/gemini-4-hydrogen-xhigh');
    expect(p2a.reasoningEffort).toBe('low');
    expect(p2a.maxConcurrency).toBe(3);
    expect(p2a.maxRequestsPerMinute).toBe(3);

    // Unset mode + key also auto-selects plan2api; env overrides apply.
    delete (globalThis as Record<string, unknown>).__kbLlm;
    resetLlmProvider();
    process.env.LLM_MODE = '';
    process.env.PLAN2API_BASE_URL = 'https://example.test/v1';
    process.env.PLAN2API_MODEL = 'custom/model';
    process.env.PLAN2API_REASONING_EFFORT = 'medium';
    const auto = getLlmProvider() as Plan2ApiProvider;
    expect(auto.kind).toBe('plan2api');
    expect(auto.baseURL).toBe('https://example.test/v1');
    expect(auto.model).toBe('custom/model');
    expect(auto.reasoningEffort).toBe('medium');

    // "off" omits reasoning_effort; unknown values fall back to low.
    expect(new Plan2ApiProvider('k', { reasoningEffort: 'off' }).reasoningEffort).toBeNull();
    expect(new Plan2ApiProvider('k', { reasoningEffort: 'turbo' }).reasoningEffort).toBe('low');

    // Concurrency override: positive integers only, clamped to 16; bad values fall back to 3.
    process.env.PLAN2API_MAX_CONCURRENCY = '2';
    expect(new Plan2ApiProvider('k').maxConcurrency).toBe(2);
    expect(new Plan2ApiProvider('k', { maxConcurrency: 99 }).maxConcurrency).toBe(16);
    expect(new Plan2ApiProvider('k', { maxConcurrency: 0 }).maxConcurrency).toBe(1);
    process.env.PLAN2API_MAX_CONCURRENCY = 'lots';
    expect(new Plan2ApiProvider('k').maxConcurrency).toBe(3);

    // RPM override: 0 disables, positive integers clamped to 1000, invalid/negative falls back to 3.
    process.env.PLAN2API_MAX_RPM = '10';
    expect(new Plan2ApiProvider('k').maxRequestsPerMinute).toBe(10);
    process.env.PLAN2API_MAX_RPM = '0';
    expect(new Plan2ApiProvider('k').maxRequestsPerMinute).toBe(0);
    process.env.PLAN2API_MAX_RPM = '-5';
    expect(new Plan2ApiProvider('k').maxRequestsPerMinute).toBe(3);
    delete process.env.PLAN2API_MAX_RPM;
  });

  it('keeps mandatory AI on plan2api even when /admin or LLM_MODE pauses per-ball commentary', () => {
    const prevEnv = process.env.NODE_ENV;
    try {
      // Stays mock during tests even with a key present.
      process.env.PLAN2API_KEY = 'test-plan2api-key';
      resetLlmProvider();
      expect(getMandatoryLlmProvider().kind).toBe('mock');

      // Outside test mode, mandatory AI ignores LLM_MODE=mock and /admin override.
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      process.env.LLM_MODE = 'mock';
      setRuntimeLlmMode('mock');
      resetLlmProvider();

      expect(getLlmProvider().kind).toBe('mock');
      const mandatory = getMandatoryLlmProvider();
      expect(mandatory.kind).toBe('plan2api');

      // When per-ball commentary is also live, both share the same Plan2ApiProvider pool.
      setRuntimeLlmMode('plan2api');
      expect(getLlmProvider()).toBe(mandatory);

      // Without a key, mandatory AI cleanly degrades to mock.
      process.env.PLAN2API_KEY = '';
      resetLlmProvider();
      expect(getMandatoryLlmProvider().kind).toBe('mock');
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
      setRuntimeLlmMode(null);
      resetLlmProvider();
    }
  });

  it('selects Rapid Router directly when only RAPIDROUTER_API_KEY is set, and chains FallbackLlmProvider when both keys exist', () => {
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.LLM_MODE = 'plan2api';
      process.env.PLAN2API_KEY = '';
      process.env.RAPIDROUTER_API_KEY = 'test-rr-key';
      resetLlmProvider();

      const direct = getLlmProvider();
      expect(direct.kind).toBe('plan2api');
      expect(direct).toBeInstanceOf(Plan2ApiProvider);
      const rr = direct as Plan2ApiProvider;
      expect(rr.label).toBe('rapidrouter');
      expect(rr.baseURL).toBe('https://rapidrouter.ai/api/v1');
      expect(rr.model).toBe('google/gemma-4-31b-it:free');
      expect(rr.reasoningEffort).toBeNull();
      expect(rr.minMaxOutputTokens).toBe(1024);
      expect(rr.maxRequestsPerMinute).toBe(3);
      expect(getLlmModelLabel(rr)).toBe('google/gemma-4-31b-it:free');

      // Mandatory AI also activates outside test mode when only Rapid Router is configured.
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      process.env.LLM_MODE = 'mock';
      resetLlmProvider();
      expect(getLlmProvider().kind).toBe('mock');
      const mandatory = getMandatoryLlmProvider();
      expect(mandatory.kind).toBe('plan2api');
      expect(getLlmModelLabel(mandatory)).toBe('google/gemma-4-31b-it:free');

      // Both keys present => Plan2API primary + Rapid Router fallback.
      process.env.PLAN2API_KEY = 'test-plan2api-key';
      process.env.LLM_MODE = 'plan2api';
      resetLlmProvider();
      const chained = getLlmProvider();
      expect(chained).toBeInstanceOf(FallbackLlmProvider);
      const fb = chained as FallbackLlmProvider;
      expect(fb.primary.label).toBe('plan2api');
      expect(fb.fallback.label).toBe('rapidrouter');
      expect(fb.fallback.model).toBe('google/gemma-4-31b-it:free');
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
      resetLlmProvider();
    }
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
      analyzeNews: async () => ({ summary: 'India beat Australia in the Boxing Day Test.', category: 'International', tags: ['India'] }),
    };
    expect((await custom.generateCommentary({ ball: makeBall() }))?.startsWith('SIX!')).toBe(true);
    expect((await custom.classifyAsk({ question: 'q', intents: [] }))?.intent).toBe('score');
    expect((await custom.analyzeNews({ title: 't', excerpt: 'e' }))?.category).toBe('International');
  });
});

interface RecordedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

interface MockGateway {
  baseURL: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

type GatewayReply = { status?: number; content?: string; contentParts?: unknown[]; raw?: unknown };
type GatewayResponder = (
  body: Record<string, unknown>,
  attempt: number,
) => GatewayReply | Promise<GatewayReply>;

async function startGateway(responder: GatewayResponder): Promise<MockGateway> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      requests.push({ url: req.url ?? '', headers: req.headers, body });
      void Promise.resolve(responder(body, requests.length)).then((result) => {
        const status = result.status ?? 200;
        const payload =
          result.raw !== undefined
            ? result.raw
            : {
                id: 'chatcmpl-test',
                object: 'chat.completion',
                created: 1,
                model: body.model,
                choices: [
                  {
                    index: 0,
                    finish_reason: 'stop',
                    message: {
                      role: 'assistant',
                      content:
                        result.contentParts !== undefined
                          ? result.contentParts
                          : (result.content ?? '{}'),
                    },
                  },
                ],
              };
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Plan2ApiProvider (OpenAI-compatible gateway)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  async function gateway(responder: GatewayResponder): Promise<MockGateway> {
    const gw = await startGateway(responder);
    cleanups.push(gw.close);
    return gw;
  }

  it('sends chat/completions with the gateway base URL, bearer key, model and JSON mode', async () => {
    const gw = await gateway(() => ({
      content: JSON.stringify({ line: 'FOUR! Arjun Sharma finds the gap at cover.' }),
    }));
    const provider = new Plan2ApiProvider('p2a-secret-key', {
      baseURL: gw.baseURL,
      model: 'gemini/gemini-4-hydrogen-xhigh',
    });
    const line = await provider.generateCommentary({ ball: makeBall() });
    expect(line).toBe('FOUR! Arjun Sharma finds the gap at cover.');

    expect(gw.requests).toHaveLength(1);
    const req = gw.requests[0];
    expect(req.url).toBe('/v1/chat/completions');
    expect(req.headers.authorization).toBe('Bearer p2a-secret-key');
    expect(req.body.model).toBe('gemini/gemini-4-hydrogen-xhigh');
    expect(req.body.reasoning_effort).toBe('low');
    expect(req.body.response_format).toEqual({ type: 'json_object' });
    expect(req.body.temperature).toBeGreaterThan(0.5);
    expect(typeof req.body.max_tokens).toBe('number');
    const messages = req.body.messages as Array<{ role: string; content: string }>;
    expect(messages[0].role).toBe('system');
    expect(messages[1].role).toBe('user');
    // Prompt carries only structured ball facts (grounding input).
    const payload = JSON.parse(messages[1].content) as Record<string, unknown>;
    expect(payload).toMatchObject({ batter: 'Arjun Sharma', runs: 1, score: { runs: 45, wickets: 1 } });
  });

  it('accepts fenced JSON and content-part arrays from the gateway', async () => {
    const gw = await gateway((_body, attempt) =>
      attempt === 1
        ? { content: '```json\n{"line":"Tidy single to mid-on."}\n```' }
        : { contentParts: [{ type: 'text', text: '{"line":"Content parts work too."}' }] },
    );
    const provider = new Plan2ApiProvider('k', { baseURL: gw.baseURL });
    expect(await provider.generateCommentary({ ball: makeBall() })).toBe('Tidy single to mid-on.');
    expect(await provider.generateCommentary({ ball: makeBall() })).toBe('Content parts work too.');
  });

  it('retries once without response_format when the gateway rejects JSON mode', async () => {
    const gw = await gateway((body) => {
      if (body.response_format) {
        return {
          status: 400,
          raw: { error: { message: 'response_format is not supported by this model', type: 'invalid_request_error' } },
        };
      }
      return { content: JSON.stringify({ line: 'Bowled him! Cleaned up.' }) };
    });
    const provider = new Plan2ApiProvider('k', { baseURL: gw.baseURL });
    expect(await provider.generateCommentary({ ball: makeBall() })).toBe('Bowled him! Cleaned up.');
    expect(gw.requests).toHaveLength(2);
    expect(gw.requests[0].body.response_format).toEqual({ type: 'json_object' });
    expect(gw.requests[1].body.response_format).toBeUndefined();
  });

  it('returns null (falls back to templates) on invalid JSON, gateway errors and timeouts', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const badJson = await gateway(() => ({ content: 'not json at all' }));
      const p1 = new Plan2ApiProvider('k', { baseURL: badJson.baseURL });
      expect(await p1.generateCommentary({ ball: makeBall() })).toBeNull();

      const failing = await gateway(() => ({ status: 500, raw: { error: { message: 'upstream exploded' } } }));
      const p2 = new Plan2ApiProvider('k', { baseURL: failing.baseURL });
      expect(await p2.moderateMessage({ text: 'hello' })).toBeNull();
      expect(failing.requests).toHaveLength(1); // maxRetries: 0 — fail fast so the feed never waits

      // Unreachable gateway → null, never throws.
      const p3 = new Plan2ApiProvider('k', { baseURL: 'http://127.0.0.1:9/v1', model: 'm' });
      expect(await p3.generateCommentary({ ball: makeBall() })).toBeNull();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('caps in-flight gateway requests at maxConcurrency and queues the rest', async () => {
    let inFlight = 0;
    let peak = 0;
    const gw = await gateway(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 60));
      inFlight -= 1;
      return { content: JSON.stringify({ line: 'Tidy single to mid-on.' }) };
    });
    const provider = new Plan2ApiProvider('k', { baseURL: gw.baseURL, maxConcurrency: 2, maxRequestsPerMinute: 0 });
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() => provider.generateCommentary({ ball: makeBall() })),
    );
    expect(results).toEqual(Array(5).fill('Tidy single to mid-on.'));
    expect(gw.requests).toHaveLength(5);
    expect(peak).toBe(2);
  });

  it('keeps the active count at one with maxConcurrency 1 across overlapping call types', async () => {
    let inFlight = 0;
    let peak = 0;
    const gw = await gateway(async (body) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 40));
      inFlight -= 1;
      const isModeration = String((body.messages as Array<{ content: string }>)[0]?.content).includes('moderator');
      return {
        content: isModeration
          ? JSON.stringify({ blocked: false, category: 'none' })
          : JSON.stringify({ line: 'Tidy single to mid-on.' }),
      };
    });
    const provider = new Plan2ApiProvider('k', { baseURL: gw.baseURL, maxConcurrency: 1 });
    const [line, verdict] = await Promise.all([
      provider.generateCommentary({ ball: makeBall() }),
      provider.moderateMessage({ text: 'great shot' }),
    ]);
    expect(line).toBe('Tidy single to mid-on.');
    expect(verdict).toEqual({ blocked: false, category: 'none' });
    expect(gw.requests).toHaveLength(2);
    expect(peak).toBe(1);
  });

  it('validates structured summary shape and parses moderation + ask routing', async () => {
    const responses: Array<{ content: string }> = [
      { content: JSON.stringify({ summary: 'Good over.', highlights: ['only one'] }) },
      {
        content: JSON.stringify({
          summary: 'Good over.',
          highlights: ['a', 'b', 'c'],
        }),
      },
      { content: JSON.stringify({ blocked: true, category: 'abuse' }) },
      {
        content: JSON.stringify({
          intent: 'batter_stats',
          answerable: true,
          batter: 'Arjun Sharma',
          over: 3,
          unknown: 'ignored',
        }),
      },
    ];
    const gw = await gateway(() => responses.shift() ?? { content: '{}' });
    const provider = new Plan2ApiProvider('k', { baseURL: gw.baseURL, maxRequestsPerMinute: 0 });

    expect(await provider.generateSummary({ facts: SAMPLE_FACTS })).toBeNull();
    expect(await provider.generateSummary({ facts: SAMPLE_FACTS })).toEqual({
      summary: 'Good over.',
      highlights: ['a', 'b', 'c'],
    });
    expect(await provider.moderateMessage({ text: 'something abusive' })).toEqual({
      blocked: true,
      category: 'abuse',
    });
    const route = await provider.classifyAsk({
      question: 'How is Arjun Sharma batting?',
      intents: ['batter_stats', 'unsupported'],
    });
    expect(route).toEqual({
      intent: 'batter_stats',
      answerable: true,
      params: { batter: 'Arjun Sharma' },
    });
  });

  it('FallbackLlmProvider tries Plan2API first and only calls Rapid Router when primary fails', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let primaryStatus = 200;
      const primaryGw = await gateway(() =>
        primaryStatus === 200
          ? { content: JSON.stringify({ line: 'Primary commentary line.' }) }
          : { status: 500, raw: { error: { message: 'plan2api down' } } },
      );
      const fallbackGw = await gateway(() => ({
        content: JSON.stringify({ line: 'Rapid Router fallback commentary.' }),
      }));

      process.env.RAPIDROUTER_BASE_URL = fallbackGw.baseURL;
      process.env.RAPIDROUTER_MODEL = 'google/gemma-4-31b-it:free';
      const primary = new Plan2ApiProvider('p2a-key', { baseURL: primaryGw.baseURL });
      const fallback = createRapidRouterProvider('rr-key');
      const chained = new FallbackLlmProvider(primary, fallback);

      // 1) Primary succeeds -> fallback is untouched.
      expect(await chained.generateCommentary({ ball: makeBall() })).toBe('Primary commentary line.');
      expect(primaryGw.requests).toHaveLength(1);
      expect(fallbackGw.requests).toHaveLength(0);
      expect(getLlmModelLabel(chained)).toBe('gemini/gemini-4-hydrogen-xhigh');

      // 2) Primary fails (500) -> automatically falls back to Rapid Router with boosted max_tokens & omitted reasoning_effort.
      primaryStatus = 500;
      expect(await chained.generateCommentary({ ball: makeBall() })).toBe('Rapid Router fallback commentary.');
      expect(primaryGw.requests).toHaveLength(2);
      expect(fallbackGw.requests).toHaveLength(1);
      expect(fallbackGw.requests[0].headers.authorization).toBe('Bearer rr-key');
      expect(fallbackGw.requests[0].body.model).toBe('google/gemma-4-31b-it:free');
      expect(fallbackGw.requests[0].body.max_tokens).toBe(1024);
      expect(fallbackGw.requests[0].body.reasoning_effort).toBeUndefined();
      expect(getLlmModelLabel(chained)).toBe('google/gemma-4-31b-it:free');

      // 3) Both fail -> returns null so callers fall back to deterministic templates.
      const deadFallback = new Plan2ApiProvider('rr-key', {
        label: 'rapidrouter',
        baseURL: 'http://127.0.0.1:9/v1',
        model: 'google/gemma-4-31b-it:free',
        reasoningEffort: 'off',
        minMaxOutputTokens: 1024,
      });
      const bothDead = new FallbackLlmProvider(primary, deadFallback);
      expect(await bothDead.generateCommentary({ ball: makeBall() })).toBeNull();
    } finally {
      delete process.env.RAPIDROUTER_BASE_URL;
      delete process.env.RAPIDROUTER_MODEL;
      errSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('enforces the default 3 requests/minute sliding window and recovers after 60 s', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const nowSpy = vi.spyOn(Date, 'now');
    try {
      let now = 1_000_000;
      nowSpy.mockImplementation(() => now);
      const gw = await gateway(() => ({
        content: JSON.stringify({ line: 'Clean drive for four.' }),
      }));
      const provider = new Plan2ApiProvider('k', { baseURL: gw.baseURL });
      expect(provider.maxRequestsPerMinute).toBe(3);

      expect(await provider.generateCommentary({ ball: makeBall() })).toBe('Clean drive for four.');
      now += 10_000;
      expect(await provider.generateCommentary({ ball: makeBall() })).toBe('Clean drive for four.');
      now += 10_000;
      expect(await provider.generateCommentary({ ball: makeBall() })).toBe('Clean drive for four.');
      expect(gw.requests).toHaveLength(3);

      // 4th call within 60 s is skipped immediately without hitting the gateway.
      now += 5_000;
      expect(await provider.generateCommentary({ ball: makeBall() })).toBeNull();
      expect(gw.requests).toHaveLength(3);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('rate limit reached (3/min)'));

      // After the oldest call ages out of the 60 s window, another call is allowed.
      now = 1_060_001;
      expect(await provider.generateCommentary({ ball: makeBall() })).toBe('Clean drive for four.');
      expect(gw.requests).toHaveLength(4);
    } finally {
      nowSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
