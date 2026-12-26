import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { query } from '@/server/db';
import type { WireBall } from '@/server/services/ballMapper';
import { simulateNextBall } from '@/server/services/ballService';
import {
  buildWicketPush,
  getVapidPublicKey,
  isPushEnabled,
  sendWicketPush,
} from '@/server/services/pushService';
import * as publicKeyRoute from '@/app/api/push/public-key/route';
import * as subscribeRoute from '@/app/api/push/subscribe/route';
import * as unsubscribeRoute from '@/app/api/push/unsubscribe/route';
import {
  apiErrorCode,
  ctx,
  jsonReq,
  readJson,
  resetDb,
  signupFan,
  waitFor,
  type FullAuth,
} from './helpers';

const webpushMock = vi.hoisted(() => ({
  setVapidDetails: vi.fn(),
  sendNotification: vi.fn(
    async (_subscription: { endpoint: string; keys?: unknown }, _payload?: string, _options?: unknown) => ({
      statusCode: 201,
    }),
  ),
}));

vi.mock('web-push', () => ({
  setVapidDetails: webpushMock.setVapidDetails,
  sendNotification: webpushMock.sendNotification,
  generateVAPIDKeys: vi.fn(() => ({ publicKey: 'generated-public', privateKey: 'generated-private' })),
}));

const VALID_SUBSCRIPTION = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
  keys: { p256dh: 'p256dh-key-value', auth: 'auth-secret-value' },
};
const WRAPPED_ENDPOINT = 'https://updates.push.services.mozilla.com/wpush/v2/wrapped';
const STALE_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/stale';

function configureVapid(): void {
  process.env.VAPID_PUBLIC_KEY = 'test-vapid-public-key';
  process.env.VAPID_PRIVATE_KEY = 'test-vapid-private-key';
  process.env.VAPID_SUBJECT = 'mailto:test@krikbuzz.test';
}

function clearVapid(): void {
  process.env.VAPID_PUBLIC_KEY = '';
  process.env.VAPID_PRIVATE_KEY = '';
  delete process.env.VAPID_SUBJECT;
}

function wicketBall(overrides: Partial<WireBall> = {}): WireBall {
  return {
    type: 'ball',
    seq: 12,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 5,
    legalBallNo: 11,
    runs: 0,
    batRuns: 0,
    extraRuns: 0,
    extraType: null,
    isLegal: true,
    isWicket: true,
    wicketType: 'caught',
    dismissed: 'Arjun Sharma',
    batter: 'Arjun Sharma',
    nonStriker: 'Rohan Mehta',
    bowler: 'Imran Qureshi',
    score: { runs: 45, wickets: 2, overs: '1.5', legalBalls: 11, runRate: 24.55 },
    commentary: null,
    commentarySource: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(async () => {
  await resetDb();
  clearVapid();
  webpushMock.setVapidDetails.mockClear();
  webpushMock.sendNotification.mockReset();
  webpushMock.sendNotification.mockResolvedValue({ statusCode: 201 });
});

afterEach(() => {
  clearVapid();
});

async function subscribeViaApi(auth: FullAuth, subscription: unknown = VALID_SUBSCRIPTION): Promise<Response> {
  return subscribeRoute.POST(
    jsonReq('/api/push/subscribe', { token: auth.token, body: subscription }),
    ctx('demo'),
  );
}

describe('Web Push API', () => {
  it('GET /api/push/public-key exposes only the public key when configured', async () => {
    const off = await publicKeyRoute.GET();
    expect(off.status).toBe(200);
    expect(await readJson(off)).toEqual({ publicKey: null, enabled: false });

    configureVapid();
    const on = await publicKeyRoute.GET();
    expect(on.status).toBe(200);
    const body = await readJson<{ publicKey: string | null; enabled: boolean }>(on);
    expect(body).toEqual({ publicKey: 'test-vapid-public-key', enabled: true });
    expect(getVapidPublicKey()).toBe('test-vapid-public-key');
    expect(isPushEnabled()).toBe(true);
  });

  it('POST /api/push/subscribe requires auth, validates the body, and returns 503 when unconfigured', async () => {
    const anon = await subscribeRoute.POST(jsonReq('/api/push/subscribe', { body: VALID_SUBSCRIPTION }), ctx('demo'));
    expect(anon.status).toBe(401);

    const fan = await signupFan('pushvalidate', 'Push Fan');
    const unconfigured = await subscribeViaApi(fan);
    expect(unconfigured.status).toBe(503);
    expect(apiErrorCode(await readJson(unconfigured))).toBe('PUSH_NOT_CONFIGURED');

    configureVapid();
    const badEndpoints = [
      'http://fcm.googleapis.com/fcm/send/insecure',
      'https://localhost/push',
      'https://127.0.0.1/push',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.1/internal',
      'https://evil.example.test/send/abc',
      'https://fcm.googleapis.com.evil.example/send/abc',
      'https://user:pass@fcm.googleapis.com/fcm/send/abc',
    ];
    for (const endpoint of badEndpoints) {
      const badEndpoint = await subscribeViaApi(fan, { ...VALID_SUBSCRIPTION, endpoint });
      expect(badEndpoint.status, endpoint).toBe(400);
      expect(apiErrorCode(await readJson(badEndpoint))).toBe('VALIDATION_ERROR');
    }

    const validHosts = [
      'https://wns2-bl2p.notify.windows.com/w/?token=abc',
      'https://web.push.apple.com/QAbc123',
      'https://android.googleapis.com/gcm/send/xyz',
    ];
    for (const endpoint of validHosts) {
      const ok = await subscribeViaApi(fan, { ...VALID_SUBSCRIPTION, endpoint });
      expect(ok.status, endpoint).toBe(201);
    }

    const missingKeys = await subscribeViaApi(fan, { endpoint: VALID_SUBSCRIPTION.endpoint, keys: {} });
    expect(missingKeys.status).toBe(400);

    const malformed = await subscribeRoute.POST(
      jsonReq('/api/push/subscribe', { token: fan.token, rawBody: '{not json' }),
      ctx('demo'),
    );
    expect(malformed.status).toBe(400);
  });

  it('subscribes, upserts by endpoint, and lets only the owner unsubscribe', async () => {
    configureVapid();
    const fanA = await signupFan('pusha', 'Push A');
    const fanB = await signupFan('pushb', 'Push B');

    const created = await subscribeViaApi(fanA);
    expect(created.status).toBe(201);
    const createdBody = await readJson<{ ok: boolean; subscription: { id: number; endpoint: string } }>(created);
    expect(createdBody.ok).toBe(true);
    expect(createdBody.subscription.endpoint).toBe(VALID_SUBSCRIPTION.endpoint);

    const rows = await query<{ user_id: string; p256dh: string }>(
      `SELECT user_id, p256dh FROM push_subscriptions WHERE endpoint = $1`,
      [VALID_SUBSCRIPTION.endpoint],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].user_id).toBe(fanA.user.id);

    // Same endpoint with refreshed keys from the same user updates in place (no duplicate row).
    const refreshed = await subscribeViaApi(fanA, {
      endpoint: VALID_SUBSCRIPTION.endpoint,
      keys: { p256dh: 'rotated-p256dh', auth: 'rotated-auth' },
    });
    expect(refreshed.status).toBe(201);
    const count = await query<{ n: number }>(`SELECT count(*)::int AS n FROM push_subscriptions`);
    expect(count.rows[0].n).toBe(1);
    const updated = await query<{ p256dh: string; auth: string }>(
      `SELECT p256dh, auth FROM push_subscriptions WHERE endpoint = $1`,
      [VALID_SUBSCRIPTION.endpoint],
    );
    expect(updated.rows[0]).toEqual({ p256dh: 'rotated-p256dh', auth: 'rotated-auth' });

    // Wrapper shape { subscription: {...} } is accepted too.
    const wrapped = await subscribeRoute.POST(
      jsonReq('/api/push/subscribe', {
        token: fanB.token,
        body: { subscription: { endpoint: WRAPPED_ENDPOINT, keys: VALID_SUBSCRIPTION.keys } },
      }),
      ctx('demo'),
    );
    expect(wrapped.status).toBe(201);

    // Another user cannot delete fan A's endpoint.
    const foreign = await unsubscribeRoute.POST(
      jsonReq('/api/push/unsubscribe', { token: fanB.token, body: { endpoint: VALID_SUBSCRIPTION.endpoint } }),
      ctx('demo'),
    );
    expect(foreign.status).toBe(200);
    expect(await readJson(foreign)).toEqual({ ok: true, removed: false });

    const anon = await unsubscribeRoute.POST(
      jsonReq('/api/push/unsubscribe', { body: { endpoint: VALID_SUBSCRIPTION.endpoint } }),
      ctx('demo'),
    );
    expect(anon.status).toBe(401);

    const owner = await unsubscribeRoute.POST(
      jsonReq('/api/push/unsubscribe', { token: fanA.token, body: { endpoint: VALID_SUBSCRIPTION.endpoint } }),
      ctx('demo'),
    );
    expect(owner.status).toBe(200);
    expect(await readJson(owner)).toEqual({ ok: true, removed: true });

    const remaining = await query<{ endpoint: string }>(`SELECT endpoint FROM push_subscriptions`);
    expect(remaining.rows.map((row) => row.endpoint)).toEqual([WRAPPED_ENDPOINT]);
  });
});

describe('wicket push payload + delivery', () => {
  it('builds a grounded wicket notification from stored ball data', () => {
    const payload = buildWicketPush('demo', wicketBall());
    expect(payload.title).toContain('Wicket');
    expect(payload.body).toBe('Arjun Sharma caught — 45/2 (1.5 ov)');
    expect(payload.url).toBe('/match/demo');
    expect(payload.tag).toBe('wicket-demo-12');
    expect(payload.matchId).toBe('demo');
    expect(payload.seq).toBe(12);

    const lbw = buildWicketPush('demo', wicketBall({ wicketType: 'lbw', dismissed: 'Rohan Mehta' }));
    expect(lbw.body).toContain('Rohan Mehta lbw');
  });

  it('sendWicketPush is a no-op without VAPID configuration', async () => {
    const result = await sendWicketPush({ matchId: 'demo', ball: wicketBall() });
    expect(result).toEqual({ sent: 0, removed: 0, total: 0 });
    expect(webpushMock.sendNotification).not.toHaveBeenCalled();
  });

  it('sendWicketPush sends to every subscription and prunes expired endpoints (410)', async () => {
    configureVapid();
    const fan = await signupFan('pushsend', 'Push Send');
    await subscribeViaApi(fan, VALID_SUBSCRIPTION);
    await subscribeViaApi(fan, {
      endpoint: STALE_ENDPOINT,
      keys: { p256dh: 'stale-p256dh', auth: 'stale-auth' },
    });

    webpushMock.sendNotification.mockImplementation(async (subscription) => {
      if (subscription.endpoint.endsWith('/stale')) {
        throw Object.assign(new Error('Gone'), { statusCode: 410 });
      }
      return { statusCode: 201 };
    });

    const result = await sendWicketPush({ matchId: 'demo', ball: wicketBall() });
    expect(result.sent).toBe(1);
    expect(result.removed).toBe(1);
    expect(result.total).toBe(2);
    expect(webpushMock.sendNotification).toHaveBeenCalledTimes(2);

    const call = webpushMock.sendNotification.mock.calls.find(
      (args) => args[0]?.endpoint === VALID_SUBSCRIPTION.endpoint,
    );
    expect(call).toBeTruthy();
    const payload = JSON.parse(String(call?.[1])) as { title: string; body: string; url: string; tag: string };
    expect(payload.title).toContain('Wicket');
    expect(payload.body).toBe('Arjun Sharma caught — 45/2 (1.5 ov)');
    expect(payload.url).toBe('/match/demo');
    expect(call?.[2]).toMatchObject({ TTL: 600, urgency: 'high', timeout: 3000 });

    const remaining = await query<{ endpoint: string }>(`SELECT endpoint FROM push_subscriptions`);
    expect(remaining.rows.map((row) => row.endpoint)).toEqual([VALID_SUBSCRIPTION.endpoint]);
  });

  it('a simulated wicket fires push asynchronously; a normal ball does not', async () => {
    configureVapid();
    const fan = await signupFan('pushball', 'Push Ball');
    await subscribeViaApi(fan);

    // rng ~0.99 lands on the last weighted outcome bucket ("wicket") in every phase.
    const result = await simulateNextBall('demo', { rng: () => 0.99 });
    expect(result.ball.isWicket).toBe(true);
    await waitFor(() => webpushMock.sendNotification.mock.calls.length > 0);
    expect(webpushMock.sendNotification).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(webpushMock.sendNotification.mock.calls[0][1])) as {
      body: string;
      matchId: string;
    };
    expect(payload.matchId).toBe('demo');
    expect(payload.body).toContain(`${result.ball.score.runs}/${result.ball.score.wickets}`);

    webpushMock.sendNotification.mockClear();
    // A single run (or dot) is not a wicket — no push should be sent.
    const normal = await simulateNextBall('demo', { rng: () => 0.4 });
    expect(normal.ball.isWicket).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(webpushMock.sendNotification).not.toHaveBeenCalled();
  });
});
