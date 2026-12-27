import { beforeEach, describe, expect, it } from 'vitest';
import { getPool, query } from '@/server/db';
import { createFreshState, type MatchState } from '@/server/domain/cricket';
import { whenCommentaryIdle } from '@/server/services/commentary';
import { simulateNextBall } from '@/server/services/ballService';
import { listSummaries } from '@/server/services/summaryService';
import { CANONICAL_REFUSAL } from '@/server/services/askService';
import { resetMemoryRateLimits } from '@/server/services/rateLimit';
import { allowedNumbersForBall, allowedNumbersForFacts, isGroundedText } from '@/server/llm/validators';
import * as healthRoute from '@/app/api/health/route';
import * as signupRoute from '@/app/api/auth/signup/route';
import * as loginRoute from '@/app/api/auth/login/route';
import * as meRoute from '@/app/api/auth/me/route';
import * as matchesRoute from '@/app/api/matches/route';
import * as matchDetailRoute from '@/app/api/matches/[id]/route';
import * as ballsRoute from '@/app/api/matches/[id]/balls/route';
import * as predictionsRoute from '@/app/api/matches/[id]/predictions/route';
import * as leaderboardRoute from '@/app/api/matches/[id]/leaderboard/route';
import * as chatRoute from '@/app/api/matches/[id]/chat/route';
import * as askRoute from '@/app/api/matches/[id]/ask/route';
import * as simulateRoute from '@/app/api/matches/[id]/simulate/route';
import * as summariesRoute from '@/app/api/matches/[id]/summaries/route';
import {
  adminAuth,
  apiErrorCode,
  ctx,
  jsonReq,
  readJson,
  resetDb,
  setMatchState,
  signupFan,
  waitFor,
  type FullAuth,
} from './helpers';

const RNG_SINGLE = () => 0.4; // picks the "1 run" outcome on every delivery

beforeEach(async () => {
  resetMemoryRateLimits();
  await resetDb();
});

async function simulate(count: number, rng: () => number = RNG_SINGLE) {
  const results = [];
  for (let i = 0; i < count; i += 1) {
    results.push(await simulateNextBall('demo', { rng, jobs: false }));
  }
  return results;
}

describe('GET /api/health', () => {
  it('returns 200 with status ok and runtime diagnostics', async () => {
    const res = await healthRoute.GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await readJson(res)) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body).toMatchObject({ live: false, news: false, simTargetMs: 2000 });
    expect(typeof body.time).toBe('string');
  });
});

describe('auth API', () => {
  it('signs up a fan, returns a JWT, and never allows role escalation through the body', async () => {
    const res = await signupRoute.POST(
      jsonReq('/api/auth/signup', {
        body: {
          email: '  New.Fan@Example.COM ',
          password: 'secret123',
          name: '  Priya S ',
          role: 'admin',
        },
      }),
    );
    expect(res.status).toBe(201);
    const body = await readJson<{ token: string; user: Record<string, unknown> }>(res);
    expect(typeof body.token).toBe('string');
    expect(body.token.split('.')).toHaveLength(3);
    expect(body.user).toMatchObject({
      email: 'new.fan@example.com',
      name: 'Priya S',
      role: 'fan',
    });
    expect(body.user).not.toHaveProperty('password_hash');
    expect(typeof body.user.id).toBe('string');

    const row = await query<{ role: string; email: string }>(
      `SELECT role, email FROM users WHERE email = $1`,
      ['new.fan@example.com'],
    );
    expect(row.rows[0]).toEqual({ role: 'fan', email: 'new.fan@example.com' });
  });

  it('rejects duplicate email with 409 EMAIL_EXISTS', async () => {
    await signupFan('dup', 'Dup User');
    const existing = (await query<{ email: string }>(`SELECT email FROM users WHERE name = 'Dup User'`))
      .rows[0].email;
    const res = await signupRoute.POST(
      jsonReq('/api/auth/signup', { body: { email: existing, password: 'secret123', name: 'Other' } }),
    );
    expect(res.status).toBe(409);
    expect(apiErrorCode(await readJson(res))).toBe('EMAIL_EXISTS');
  });

  it('validates signup input (400) and malformed JSON', async () => {
    for (const body of [
      { email: 'not-an-email', password: 'secret123', name: 'A' },
      { email: 'a@b.co', password: '123', name: 'A' },
      { email: 'a@b.co', password: 'secret123', name: '' },
      {},
    ]) {
      const res = await signupRoute.POST(jsonReq('/api/auth/signup', { body }));
      expect(res.status).toBe(400);
      expect(apiErrorCode(await readJson(res))).toBe('VALIDATION_ERROR');
    }
    const badJson = await signupRoute.POST(jsonReq('/api/auth/signup', { rawBody: '{oops' }));
    expect(badJson.status).toBe(400);
    expect(apiErrorCode(await readJson(badJson))).toBe('INVALID_JSON');
  });

  it('logs in seeded fan + admin accounts, rejects bad credentials with 401 INVALID_CREDENTIALS', async () => {
    const admin = await adminAuth();
    expect(admin.user.role).toBe('admin');
    const fan = await loginRoute.POST(
      jsonReq('/api/auth/login', { body: { email: 'FAN@krikbuzz.test', password: 'Fan@12345' } }),
    );
    expect(fan.status).toBe(200);
    const fanBody = await readJson<FullAuth>(fan);
    expect(fanBody.user).toMatchObject({ email: 'fan@krikbuzz.test', role: 'fan', name: 'Demo Fan' });

    const wrong = await loginRoute.POST(
      jsonReq('/api/auth/login', { body: { email: 'fan@krikbuzz.test', password: 'wrong-password' } }),
    );
    expect(wrong.status).toBe(401);
    expect(apiErrorCode(await readJson(wrong))).toBe('INVALID_CREDENTIALS');

    const unknown = await loginRoute.POST(
      jsonReq('/api/auth/login', { body: { email: 'nobody@krikbuzz.test', password: 'whatever1' } }),
    );
    expect(unknown.status).toBe(401);
    expect(apiErrorCode(await readJson(unknown))).toBe('INVALID_CREDENTIALS');
  });

  it('GET /api/auth/me requires a valid Bearer token and rejects malformed, tampered, and missing tokens', async () => {
    const fan = await loginRoute.POST(
      jsonReq('/api/auth/login', { body: { email: 'fan@krikbuzz.test', password: 'Fan@12345' } }),
    ).then((r) => readJson<FullAuth>(r));

    const ok = await meRoute.GET(jsonReq('/api/auth/me', { token: fan.token }), {});
    expect(ok.status).toBe(200);
    expect((await readJson<{ user: { email: string } }>(ok)).user.email).toBe('fan@krikbuzz.test');

    const missing = await meRoute.GET(jsonReq('/api/auth/me'), {});
    expect(missing.status).toBe(401);
    expect(apiErrorCode(await readJson(missing))).toBe('UNAUTHORIZED');

    const [h, p, s] = fan.token.split('.');
    const tampered = await meRoute.GET(
      jsonReq('/api/auth/me', { token: `${h}.${p.slice(0, -3)}abc.${s}` }),
      {},
    );
    expect(tampered.status).toBe(401);

    const badScheme = await meRoute.GET(
      new Request('http://localhost/api/auth/me', { headers: { Authorization: `Basic ${fan.token}` } }),
      {},
    );
    expect(badScheme.status).toBe(401);

    const garbage = await meRoute.GET(jsonReq('/api/auth/me', { token: 'not.a.jwt' }), {});
    expect(garbage.status).toBe(401);
  });
});

describe('matches, simulation and balls API', () => {
  it('lists matches and returns the demo match detail', async () => {
    const listRes = await matchesRoute.GET();
    expect(listRes.status).toBe(200);
    const list = await readJson<{ matches: Array<Record<string, unknown>> }>(listRes);
    expect(list.matches).toHaveLength(1);
    expect(list.matches[0]).toMatchObject({
      id: 'demo',
      status: 'live',
      innings: 1,
      cycle: 1,
      lastSeq: 0,
      prediction: { open: true, innings: 1, over: 0, cycle: 1 },
      score: { runs: 0, wickets: 0, overs: '0.0', legalBalls: 0, runRate: 0 },
    });

    const detailRes = await matchDetailRoute.GET(jsonReq('/api/matches/demo'), ctx('demo'));
    expect(detailRes.status).toBe(200);
    const detail = await readJson<{ match: { recentBalls: unknown[]; summaries: unknown[] } }>(detailRes);
    expect(detail.match.recentBalls).toEqual([]);
    expect(detail.match.summaries).toEqual([]);

    const missing = await matchDetailRoute.GET(jsonReq('/api/matches/nope'), ctx('nope'));
    expect(missing.status).toBe(404);
    expect(apiErrorCode(await readJson(missing))).toBe('MATCH_NOT_FOUND');
  });

  it('POST /simulate is admin-only: 401 without token, 403 for fan, 200 for admin', async () => {
    const fan = await signupFan('simfan');
    const admin = await adminAuth();

    const anon = await simulateRoute.POST(
      jsonReq('/api/matches/demo/simulate', { method: 'POST' }),
      ctx('demo'),
    );
    expect(anon.status).toBe(401);
    expect(apiErrorCode(await readJson(anon))).toBe('UNAUTHORIZED');

    const asFan = await simulateRoute.POST(
      jsonReq('/api/matches/demo/simulate', { method: 'POST', token: fan.token, body: {} }),
      ctx('demo'),
    );
    expect(asFan.status).toBe(403);
    expect(apiErrorCode(await readJson(asFan))).toBe('FORBIDDEN');

    const asAdmin = await simulateRoute.POST(
      jsonReq('/api/matches/demo/simulate', { method: 'POST', token: admin.token, body: {} }),
      ctx('demo'),
    );
    expect(asAdmin.status).toBe(200);
    const body = await readJson<{ ball: Record<string, unknown> }>(asAdmin);
    expect(body.ball).toMatchObject({ type: 'ball', seq: 1, cycle: 1, innings: 1 });
    expect(body.ball).toHaveProperty('score');
    expect(body.ball).toHaveProperty('commentary');

    const many = await simulateRoute.POST(
      jsonReq('/api/matches/demo/simulate', { method: 'POST', token: admin.token, body: { count: 3 } }),
      ctx('demo'),
    );
    expect(many.status).toBe(200);
    const manyBody = await readJson<{ ball: { seq: number }; balls: Array<{ seq: number }> }>(many);
    expect(manyBody.balls.map((b) => b.seq)).toEqual([2, 3, 4]);
    expect(manyBody.ball.seq).toBe(4);

    const invalidCount = await simulateRoute.POST(
      jsonReq('/api/matches/demo/simulate', { method: 'POST', token: admin.token, body: { count: 99 } }),
      ctx('demo'),
    );
    expect(invalidCount.status).toBe(400);

    const unknownMatch = await simulateRoute.POST(
      jsonReq('/api/matches/nope/simulate', { method: 'POST', token: admin.token, body: {} }),
      ctx('nope'),
    );
    expect(unknownMatch.status).toBe(404);
  });

  it('GET /balls?since= returns only balls strictly after seq, in order, with validation', async () => {
    await simulate(4, () => 0.4);
    const all = await ballsRoute.GET(jsonReq('/api/matches/demo/balls?since=0'), ctx('demo'));
    expect(all.status).toBe(200);
    const allBody = await readJson<{ balls: Array<{ seq: number; type: string }> }>(all);
    expect(allBody.balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    expect(allBody.balls.every((b) => b.type === 'ball')).toBe(true);

    const after = await ballsRoute.GET(jsonReq('/api/matches/demo/balls?since=2'), ctx('demo'));
    const afterBody = await readJson<{ balls: Array<{ seq: number }> }>(after);
    expect(afterBody.balls.map((b) => b.seq)).toEqual([3, 4]);

    const latest = await ballsRoute.GET(
      jsonReq('/api/matches/demo/balls?since=4&limit=10'),
      ctx('demo'),
    );
    expect((await readJson<{ balls: unknown[] }>(latest)).balls).toEqual([]);

    for (const bad of ['since=-1', 'since=abc', 'since=1.5', 'limit=abc']) {
      const res = await ballsRoute.GET(
        jsonReq(`/api/matches/demo/balls?${bad}`),
        ctx('demo'),
      );
      expect(res.status).toBe(400);
      expect(apiErrorCode(await readJson(res))).toBe('VALIDATION_ERROR');
    }
    const missing = await ballsRoute.GET(jsonReq('/api/matches/nope/balls?since=0'), ctx('nope'));
    expect(missing.status).toBe(404);
  });

  it('flat ball payload carries score + commentary that stays grounded', async () => {
    const admin = await adminAuth();
    const res = await simulateRoute.POST(
      jsonReq('/api/matches/demo/simulate', { method: 'POST', token: admin.token, body: {} }),
      ctx('demo'),
    );
    expect(res.status).toBe(200);
    await whenCommentaryIdle();
    const ballsRes = await ballsRoute.GET(jsonReq('/api/matches/demo/balls?since=0'), ctx('demo'));
    const ball = (await readJson<{ balls: Array<Record<string, any>> }>(ballsRes)).balls[0];
    expect(typeof ball.commentary).toBe('string');
    expect(ball.commentary.length).toBeGreaterThan(0);
    expect(ball.commentary.length).toBeLessThanOrEqual(140);
    expect(ball.commentarySource).toBe('fallback'); // LLM_MODE=mock in tests: no API key needed
    const allowed = allowedNumbersForBall(ball as never);
    expect(isGroundedText(ball.commentary, allowed, { maxLength: 140 })).toBe(true);
  });
});

describe('predictions, scoring and leaderboard API', () => {
  it('validates auth/body, enforces one pick per over, and locks at over start', async () => {
    const fan = await signupFan('predfan');
    const body = { innings: 1, over: 0, bucket: '6-10' };

    const anon = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', { method: 'POST', body }),
      ctx('demo'),
    );
    expect(anon.status).toBe(401);

    for (const bad of [
      { innings: 1, over: 0, bucket: '12+' },
      { innings: 3, over: 0, bucket: '0-5' },
      { innings: 1, over: 20, bucket: '0-5' },
      { innings: 1, over: 0 },
    ]) {
      const res = await predictionsRoute.POST(
        jsonReq('/api/matches/demo/predictions', { method: 'POST', token: fan.token, body: bad }),
        ctx('demo'),
      );
      expect(res.status).toBe(400);
      expect(apiErrorCode(await readJson(res))).toBe('VALIDATION_ERROR');
    }

    const created = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', { method: 'POST', token: fan.token, body }),
      ctx('demo'),
    );
    expect(created.status).toBe(201);
    const createdBody = await readJson<{ prediction: Record<string, unknown> }>(created);
    expect(createdBody.prediction).toMatchObject({
      innings: 1,
      over: 0,
      bucket: '6-10',
      status: 'pending',
    });

    const dup = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        token: fan.token,
        body: { ...body, bucket: '0-5' },
      }),
      ctx('demo'),
    );
    expect(dup.status).toBe(409);
    expect(apiErrorCode(await readJson(dup))).toBe('ALREADY_PREDICTED');

    const wrongOver = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        token: fan.token,
        body: { innings: 1, over: 1, bucket: '0-5' },
      }),
      ctx('demo'),
    );
    expect(wrongOver.status).toBe(409);
    expect(apiErrorCode(await readJson(wrongOver))).toBe('PREDICTION_LOCKED');

    // One ball into over 0 -> prediction window moves to over 1; over 0 is locked.
    await simulate(1);
    const locked = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        token: fan.token,
        body: { innings: 1, over: 0, bucket: '0-5' },
      }),
      ctx('demo'),
    );
    expect(locked.status).toBe(409);
    expect(apiErrorCode(await readJson(locked))).toBe('PREDICTION_LOCKED');

    const nextOver = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        token: fan.token,
        body: { innings: 1, over: 1, bucket: '0-5' },
      }),
      ctx('demo'),
    );
    expect(nextOver.status).toBe(201);

    const mine = await predictionsRoute.GET(
      jsonReq('/api/matches/demo/predictions', { token: fan.token }),
      ctx('demo'),
    );
    expect(mine.status).toBe(200);
    const list = await readJson<{ predictions: Array<{ over: number; status: string }> }>(mine);
    expect(list.predictions.map((p) => p.over)).toEqual([1, 0]);
  });

  it('scores overs at 10 / 3 / 0 points, updates the leaderboard + `me`, and survives the window lock', async () => {
    const exact = await signupFan('exact', 'Exact Fan');
    const near = await signupFan('near', 'Near Fan');
    const far = await signupFan('far', 'Far Fan');
    const fan = await signupFan('spectator', 'Spectator');

    // Over 0: everyone predicts the same over from a fresh match; exact picks 6-10.
    const place = async (auth: FullAuth, innings: number, over: number, bucket: string) => {
      const res = await predictionsRoute.POST(
        jsonReq('/api/matches/demo/predictions', {
          method: 'POST',
          token: auth.token,
          body: { innings, over, bucket },
        }),
        ctx('demo'),
      );
      expect(res.status).toBe(201);
    };

    await place(exact, 1, 0, '6-10');
    await place(near, 1, 0, '0-5'); // one off now, but this is over 0: 0-5 vs 6-10 = 3
    await place(far, 1, 0, '11+'); // 11+ vs 6-10 = 3

    // Six legal single-run balls -> 6 runs in over 0 -> bucket 6-10.
    const results = await simulate(6);
    expect(results[5].flags.overCompleted).toBe(true);
    expect(results[5].overRuns).toBe(6);
    expect(results[5].actualBucket).toBe('6-10');
    const scoredByUser = new Map(results[5].scored.map((s) => [s.userId, s.points]));
    expect(scoredByUser.get(exact.user.id)).toBe(10);
    expect(scoredByUser.get(near.user.id)).toBe(3);
    expect(scoredByUser.get(far.user.id)).toBe(3); // 11+ vs 6-10 is adjacent
    expect(scoredByUser.has(fan.user.id)).toBe(false);

    // Over 1: exact again 6-10, near picks 0-5 -> 3, far picks 0-5 -> 3.
    await place(exact, 1, 1, '6-10');
    await place(near, 1, 1, '0-5');
    await place(far, 1, 1, '0-5'); // 0-5 vs 6-10 = 3

    await simulate(6);
    // Wait: after simulate(6) with 1-run balls, over 1 total = 6 -> 6-10.
    // exact: 20 pts (2 exact), near: 6 pts (2 near), far: 6 pts (2 near).

    const boardRes = await leaderboardRoute.GET(
      jsonReq('/api/matches/demo/leaderboard', { token: fan.token }),
      ctx('demo'),
    );
    expect(boardRes.status).toBe(200);
    const board = await readJson<{
      leaderboard: Array<{ rank: number; userId: string; points: number; exact: number; near: number; scored: number; name: string }>;
      me: { rank: number | null; points: number; scored: number };
    }>(boardRes);
    // All three tied on 6 points at rank 2; Far Fan sorts before Near Fan by name.
    expect(board.leaderboard.map((e) => e.name)).toEqual(['Exact Fan', 'Far Fan', 'Near Fan']);
    expect(board.leaderboard.map((e) => e.points)).toEqual([20, 6, 6]);
    expect(board.leaderboard[0]).toMatchObject({ rank: 1, exact: 2, near: 0, scored: 2 });
    expect(board.leaderboard[1]).toMatchObject({ rank: 2, exact: 0, near: 2, scored: 2 });
    expect(board.leaderboard[2]).toMatchObject({ rank: 2, exact: 0, near: 2, scored: 2 });
    expect(board.me).toMatchObject({ rank: null, points: 0, scored: 0, userId: fan.user.id });

    // Anonymous leaderboard has no `me`; invalid token is treated as anonymous.
    const anon = await leaderboardRoute.GET(jsonReq('/api/matches/demo/leaderboard'), ctx('demo'));
    const anonBody = await readJson<{ leaderboard: unknown[]; me?: unknown }>(anon);
    expect(anonBody.leaderboard).toHaveLength(3);
    expect(anonBody).not.toHaveProperty('me');

    const badToken = await leaderboardRoute.GET(
      jsonReq('/api/matches/demo/leaderboard', { token: 'broken.token.here' }),
      ctx('demo'),
    );
    expect(badToken.status).toBe(200);
    expect(await readJson(badToken)).not.toHaveProperty('me');

    // My predictions list now shows scored rows with points.
    const mineExact = await predictionsRoute.GET(
      jsonReq('/api/matches/demo/predictions', { token: exact.token }),
      ctx('demo'),
    );
    const mineList = await readJson<{ predictions: Array<{ over: number; status: string; runs: number; points: number }> }>(mineExact);
    expect(mineList.predictions.map((p) => [p.over, p.status, p.runs, p.points])).toEqual([
      [1, 'scored', 6, 10],
      [0, 'scored', 6, 10],
    ]);
  });

  it('gives 0 points for a non-adjacent pick (0-5 vs 11+) and 3 for 6-10 vs 11+', async () => {
    const fanZero = await signupFan('zero', 'Zero Fan');
    const fanNear = await signupFan('adj', 'Adjacent Fan');
    // Force a big over: every ball is a six (rng 0.62 → six in powerplay? verify weights order).
    // Powerplay cumulative: dot .30, one .60, two .71, three .73, four .87, six .92, wide .955, ...
    // Use deterministic bat runs directly through applyBall? Simulate uses weighted nextOutcome, so pick
    // rng = 0.56 → lands in "one" (0.30..0.60) not six. Use rng = 0.88 → "six" (0.87..0.92).
    const rngSix = () => 0.88;

    const p1 = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        token: fanZero.token,
        body: { innings: 1, over: 0, bucket: '0-5' },
      }),
      ctx('demo'),
    );
    expect(p1.status).toBe(201);
    const p2 = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        token: fanNear.token,
        body: { innings: 1, over: 0, bucket: '6-10' },
      }),
      ctx('demo'),
    );
    expect(p2.status).toBe(201);

    const results = await simulate(6, rngSix);
    const last = results[results.length - 1];
    // All six deliveries in over 0 are sixes (rng 0.88 lands in the 'six' weight bucket).
    expect(last.overRuns).toBe(36);
    expect(last.actualBucket).toBe('11+');
    expect(last.scored.length).toBe(2);
    const zero = last.scored.find((s) => s.userId === fanZero.user.id);
    const near = last.scored.find((s) => s.userId === fanNear.user.id);
    expect(zero?.points).toBe(0); // 0-5 vs 11+ is not adjacent => 0 points
    expect(near?.points).toBe(3); // 6-10 vs 11+ is adjacent => 3 points
  });
});

describe('chat API (moderation + rate limit)', () => {
  it('requires auth, validates text, persists + broadcasts clean banter', async () => {
    const fan = await signupFan('chatfan', 'Chat Fan');
    const anon = await chatRoute.POST(
      jsonReq('/api/matches/demo/chat', { method: 'POST', body: { text: 'hello' } }),
      ctx('demo'),
    );
    expect(anon.status).toBe(401);

    const empty = await chatRoute.POST(
      jsonReq('/api/matches/demo/chat', { method: 'POST', token: fan.token, body: { text: '   ' } }),
      ctx('demo'),
    );
    expect(empty.status).toBe(400);

    const tooLong = await chatRoute.POST(
      jsonReq('/api/matches/demo/chat', { method: 'POST', token: fan.token, body: { text: 'x'.repeat(301) } }),
      ctx('demo'),
    );
    expect(tooLong.status).toBe(400);

    const ok = await chatRoute.POST(
      jsonReq('/api/matches/demo/chat', {
        method: 'POST',
        token: fan.token,
        body: { text: 'What a terrible shot, umpire is blind! 😂' },
      }),
      ctx('demo'),
    );
    expect(ok.status).toBe(201);
    const saved = await readJson<{ message: Record<string, unknown> }>(ok);
    expect(saved.message).toMatchObject({
      userId: fan.user.id,
      name: 'Chat Fan',
      text: 'What a terrible shot, umpire is blind! 😂',
    });

    const list = await chatRoute.GET(jsonReq('/api/matches/demo/chat?limit=10'), ctx('demo'));
    const messages = (await readJson<{ messages: Array<{ text: string }> }>(list)).messages;
    expect(messages.map((m) => m.text)).toEqual(['What a terrible shot, umpire is blind! 😂']);

    const missing = await chatRoute.POST(
      jsonReq('/api/matches/nope/chat', { method: 'POST', token: fan.token, body: { text: 'hi' } }),
      ctx('nope'),
    );
    expect(missing.status).toBe(404);
  });

  it('blocks abusive messages with 422 and does not persist them — while allowing cricket banter', async () => {
    const fan = await signupFan('modfan', 'Mod Fan');
    const admin = await adminAuth();
    const blockedTexts = [
      'you are an idiot',
      'shut up moron',
      "I'll kill you",
      'buy now free iphone at https://spam.example',
      'madarchod umpire',
      'call me 9876543210',
    ];
    for (const text of blockedTexts) {
      // Use fresh users so the 5/10s chat rate limit doesn't mask moderation.
      const u = await signupFan(`blocked${Math.random().toString(36).slice(2, 8)}`);
      const res = await chatRoute.POST(
        jsonReq('/api/matches/demo/chat', { method: 'POST', token: u.token, body: { text } }),
        ctx('demo'),
      );
      expect(res.status, `expected 422 for "${text}"`).toBe(422);
      expect(apiErrorCode(await readJson(res))).toBe('MESSAGE_BLOCKED');
    }

    // Moderation audit rows were written, without storing the raw blocked text.
    const audits = await query<{ source: string; category: string }>(
      `SELECT source, category FROM moderation_events`,
    );
    expect(audits.rows.length).toBe(blockedTexts.length);
    expect(audits.rows.every((r) => r.source === 'blocklist')).toBe(true);

    const persisted = await query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM chat_messages`);
    expect(persisted.rows[0].count).toBe('0');

    // Banter passes.
    const banter = await chatReq(fan.token, 'Drop the captain, this field placement is criminal!');
    expect(banter.status).toBe(201);
    void admin;
  });

  async function chatReq(token: string, text: string): Promise<Response> {
    return chatRoute.POST(jsonReq('/api/matches/demo/chat', { method: 'POST', token, body: { text } }), ctx('demo'));
  }

  it('enforces exactly 5 messages per 10 seconds per user with 429 + Retry-After, counting blocked attempts', async () => {
    const fan = await signupFan('ratelimit', 'Rate Fan');
    for (let i = 0; i < 5; i += 1) {
      const res = await chatReqFor(fan.token, `Ball ${i + 1} was a beauty!`);
      expect(res.status).toBe(201);
    }
    const sixth = await chatReqFor(fan.token, 'One too many');
    expect(sixth.status).toBe(429);
    expect(sixth.headers.get('retry-after')).toMatch(/^\d+$/);
    const body = await readJson<{ error: string; details: { retryAfterSeconds: number }; message: string }>(sixth);
    expect(body.error).toBe('RATE_LIMITED');
    expect(body.details.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(body.details.retryAfterSeconds).toBeLessThanOrEqual(10);

    // Blocked attempts count toward the limit: 5 blocked -> the next (clean) message is 429.
    const fan2 = await signupFan('ratelimit2', 'Rate Fan 2');
    for (let i = 0; i < 5; i += 1) {
      const res = await chatReqFor(fan2.token, 'you are an idiot');
      expect(res.status).toBe(422);
    }
    const afterBlocked = await chatReqFor(fan2.token, 'clean message');
    expect(afterBlocked.status).toBe(429);

    // Validation errors happen before the limiter and do not consume quota.
    const fan3 = await signupFan('ratelimit3', 'Rate Fan 3');
    for (let i = 0; i < 3; i += 1) {
      const bad = await chatReqFor(fan3.token, '   ');
      expect(bad.status).toBe(400);
    }
    for (let i = 0; i < 5; i += 1) {
      const ok = await chatReqFor(fan3.token, `Valid message ${i + 1}`);
      expect(ok.status).toBe(201);
    }
    const over = await chatReqFor(fan3.token, 'sixth valid');
    expect(over.status).toBe(429);
  });

  async function chatReqFor(token: string, text: string): Promise<Response> {
    return chatRoute.POST(jsonReq('/api/matches/demo/chat', { method: 'POST', token, body: { text } }), ctx('demo'));
  }
});

describe('POST /api/matches/:id/ask (grounded AI, mock LLM)', () => {
  async function ask(question: string, id = 'demo'): Promise<Response> {
    return askRoute.POST(jsonReq(`/api/matches/${id}/ask`, { body: { question } }), ctx(id));
  }

  it('answers score / top scorer / target / over runs / leaderboard from stored facts', async () => {
    await simulate(6); // 6 legal singles -> 6/0 after 1.0 overs
    const score = await ask("What's the current score?");
    expect(score.status).toBe(200);
    const scoreAnswer = (await readJson<{ answer: string }>(score)).answer;
    expect(scoreAnswer).toContain('Mumbai Mavericks are 6/0 after 1.0 overs');
    expect(scoreAnswer).toContain('run rate 6');

    const top = await readJson<{ answer: string }>(await ask('Who is the top scorer?'));
    expect(top.answer).toContain('Arjun Sharma is the top scorer');
    expect(top.answer).toContain('3 runs off 3 balls');

    const target = await readJson<{ answer: string }>(await ask('What is the target?'));
    expect(target.answer).toContain('Mumbai Mavericks are batting first at 6/0 after 1.0 overs');

    const over = await readJson<{ answer: string }>(await ask('How many runs in over 1?'));
    expect(over.answer).toBe('Over 1 of innings 1 went for 6 run(s) across 6 deliveries.');

    const upcoming = await readJson<{ answer: string }>(await ask('How many runs in over 5?'));
    expect(upcoming.answer).toContain('No deliveries have been bowled in over 5 of innings 1 yet');

    const board = await readJson<{ answer: string }>(await ask('Who leads the leaderboard?'));
    expect(board.answer).toContain('leaderboard is empty');

    const prediction = await readJson<{ answer: string }>(await ask('Can I predict the next over?'));
    expect(prediction.answer).toContain('Predictions are open for innings 1, over 2');

    const wickets = await readJson<{ answer: string }>(await ask('Who has the most wickets?'));
    expect(wickets.answer).toContain('No bowler has taken a wicket yet');

    const recent = await readJson<{ answer: string }>(await ask('What happened in the last 3 balls?'));
    expect(recent.answer).toContain('Last 3 delivery(s)');
    expect(recent.answer).toContain('1, 1, 1');

    const player = await readJson<{ answer: string }>(await ask('How is Arjun Sharma batting?'));
    expect(player.answer).toContain('Arjun Sharma has 3 runs off 3 balls');
    expect(player.answer).toContain("is at the non-striker's end");
  });

  it('runs parallel multi-tool queries and player/team comparisons grounded in DB facts', async () => {
    await simulate(6); // 6 singles -> 6/0 after 1.0 overs
    const multi = await readJson<{
      answer: string;
      mode: string;
      tools: Array<{ tool: string; ok: boolean }>;
      latencyMs: number;
    }>(await ask("What's the current score and who is the top scorer and what happened in the last 3 balls?"));
    expect(multi.mode).toBe('parallel');
    expect(multi.tools.length).toBeGreaterThanOrEqual(3);
    expect(multi.tools.every((t) => t.ok)).toBe(true);
    expect(multi.answer).toContain('Mumbai Mavericks are 6/0 after 1.0 overs');
    expect(multi.answer).toContain('Arjun Sharma is the top scorer');
    expect(multi.answer).toContain('Last 3 delivery(s)');

    const cmpPlayers = await readJson<{ answer: string; mode: string; tools: Array<{ tool: string }> }>(
      await ask('Compare top batters'),
    );
    expect(cmpPlayers.mode).toBe('compare');
    expect(cmpPlayers.tools[0]?.tool).toBe('compare_players');
    expect(cmpPlayers.answer).toContain('Arjun Sharma');

    const cmpTeams = await readJson<{ answer: string; mode: string; tools: Array<{ tool: string }> }>(
      await ask('Compare both innings'),
    );
    expect(cmpTeams.mode).toBe('compare');
    expect(cmpTeams.tools[0]?.tool).toBe('compare_teams');
    expect(cmpTeams.answer).toContain('6/0');
  });

  it('refuses unsupported / out-of-scope questions with the canonical refusal (no invented numbers)', async () => {
    await simulate(2);
    const questions = [
      'Who won the 2011 World Cup?',
      "What's the weather in Mumbai tonight?",
      'Who will win this match?',
      'How many runs in over 25?',
      'Tell me a joke',
      'What is Virat Kohli average?',
    ];
    for (const q of questions) {
      const res = await ask(q);
      expect(res.status, `expected 200 for "${q}"`).toBe(200);
      const { answer } = await readJson<{ answer: string }>(res);
      expect(answer, `expected refusal for "${q}"`).toBe(CANONICAL_REFUSAL);
    }
    const missing = await ask("What's the score?", 'nope');
    expect(missing.status).toBe(404);
    const blank = await ask('   ');
    expect(blank.status).toBe(400);
    const tooLong = await ask('a'.repeat(301));
    expect(tooLong.status).toBe(400);
  });

  it('rate-limits public ask, login, and signup endpoints with 429 + Retry-After', async () => {
    for (let i = 0; i < 12; i += 1) {
      const ok = await askRoute.POST(
        jsonReq('/api/matches/demo/ask', {
          body: { question: "What's the current score?" },
          headers: { 'x-forwarded-for': '203.0.113.10' },
        }),
        ctx('demo'),
      );
      expect(ok.status).toBe(200);
    }
    const blockedAsk = await askRoute.POST(
      jsonReq('/api/matches/demo/ask', {
        body: { question: "What's the current score?" },
        headers: { 'x-forwarded-for': '203.0.113.10' },
      }),
      ctx('demo'),
    );
    expect(blockedAsk.status).toBe(429);
    expect(blockedAsk.headers.get('retry-after')).toBeTruthy();
    expect(apiErrorCode(await readJson(blockedAsk))).toBe('RATE_LIMITED');

    for (let i = 0; i < 5; i += 1) {
      const res = await signupRoute.POST(
        jsonReq('/api/auth/signup', {
          body: { email: `rl${i}@test.local`, password: 'password123', name: `RL ${i}` },
          headers: { 'x-forwarded-for': '203.0.113.11' },
        }),
      );
      expect(res.status).toBe(201);
    }
    const blockedSignup = await signupRoute.POST(
      jsonReq('/api/auth/signup', {
        body: { email: 'rl5@test.local', password: 'password123', name: 'RL 5' },
        headers: { 'x-forwarded-for': '203.0.113.11' },
      }),
    );
    expect(blockedSignup.status).toBe(429);
    expect(blockedSignup.headers.get('retry-after')).toBeTruthy();
    expect(apiErrorCode(await readJson(blockedSignup))).toBe('RATE_LIMITED');
  });
});

describe('innings summary job (G2) + summaries API', () => {
  it('generates a grounded summary with exactly 3 highlights when an innings ends, and voids stale pending picks', async () => {
    const fan = await signupFan('summaryfan', 'Summary Fan');
    const nearEnd: MatchState = {
      ...createFreshState(),
      legalBalls: 119,
      deliveriesInOver: 5,
      runs: 50,
    };
    await setMatchState('demo', nearEnd);

    // Window while the last over of innings 1 is in progress = innings 2 over 0 (opens early).
    const earlyRes = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        token: fan.token,
        body: { innings: 2, over: 0, bucket: '0-5' },
      }),
      ctx('demo'),
    );
    expect(earlyRes.status).toBe(201);

    // Simulate a stale pending pick for an over that will never be bowled (synthetic state jump).
    await getPool().query(
      `INSERT INTO predictions (user_id, match_id, cycle, innings, over, bucket, status)
       VALUES ($1, 'demo', 1, 1, 12, '11+', 'pending')`,
      [fan.user.id],
    );

    const lastBall = await simulateNextBall('demo', { rng: RNG_SINGLE }); // 120th legal ball, 1 run
    expect(lastBall.flags.inningsEnded).toBe(true);
    expect(lastBall.flags.matchEnded).toBe(false);
    expect(lastBall.inningsFacts).toMatchObject({
      innings: 1,
      runs: 51,
      wickets: 0,
      legalBalls: 120,
      result: 'innings_break',
    });
    expect(lastBall.nextState.innings).toBe(2);
    expect(lastBall.nextState.target).toBe(52);

    // Stale pending pick voided; the legitimate future-innings pick stays pending.
    const rows = await query<{ over: number; status: string }>(
      `SELECT over, status FROM predictions WHERE user_id = $1 ORDER BY over ASC`,
      [fan.user.id],
    );
    expect(rows.rows.find((r) => r.over === 12)?.status).toBe('void');
    expect(rows.rows.find((r) => r.over === 0)?.status).toBe('pending');

    // The summary job runs async after commit; wait for it to become ready.
    const ready = await waitFor(async () => {
      const list = await listSummaries('demo', 5);
      return list.length > 0 ? list[0] : null;
    });
    expect(ready.innings).toBe(1);
    expect(ready.cycle).toBe(1);
    expect(ready.status).toBe('ready');
    expect(ready.highlights).toHaveLength(3);
    expect(ready.summary).toBeTruthy();
    expect(ready.summary).toContain('Mumbai Mavericks posted 51/0 in 20.0 overs');
    expect(ready.source).toBe('fallback'); // LLM_MODE=mock

    // Grounding: every numeric token in summary + highlights exists in the stored facts.
    const facts = ready.facts;
    const allowed = allowedNumbersForFacts(facts);
    expect(isGroundedText(ready.summary, allowed, { maxLength: 380 })).toBe(true);
    for (const line of ready.highlights) {
      expect(isGroundedText(line, allowed, { maxLength: 160 })).toBe(true);
    }

    // API exposes the summary and the fresh chase state.
    const apiRes = await summariesRoute.GET(jsonReq('/api/matches/demo/summaries'), ctx('demo'));
    expect(apiRes.status).toBe(200);
    const api = await readJson<{ summaries: Array<{ summary: string; highlights: string[] }> }>(apiRes);
    expect(api.summaries).toHaveLength(1);
    expect(api.summaries[0].highlights).toHaveLength(3);

    const detailRes = await matchDetailRoute.GET(jsonReq('/api/matches/demo'), ctx('demo'));
    const detail = await readJson<{ match: { innings: number; target: number; recentBalls: unknown[]; summaries: unknown[] } }>(detailRes);
    expect(detail.match).toMatchObject({ innings: 2, target: 52 });
    expect(detail.match.recentBalls.length).toBeGreaterThan(0);
    expect(detail.match.summaries).toHaveLength(1);

    // The chase now answers target questions.
    const targetAnswer = await readJson<{ answer: string }>(
      await askRoute.POST(
        jsonReq('/api/matches/demo/ask', { body: { question: 'What is the target?' } }),
        ctx('demo'),
      ),
    );
    expect(targetAnswer.answer).toContain('Mumbai Mavericks set a target of 52');
    expect(targetAnswer.answer).toContain('Chennai Chargers need 52 runs from 120 balls');
    await whenCommentaryIdle();
  });
});
