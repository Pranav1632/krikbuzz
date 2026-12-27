import { afterEach, describe, expect, it } from 'vitest';
import { isFeedPollerWorker } from '../server/config';
import { query } from '../server/db';
import { SingleFlightCache } from '../server/live/cache';
import {
  buildAdminPanelSetCookie,
  createAdminPanelCookieValue,
  readAdminPanelSession,
  verifyAdminPanelCredentials,
} from '../server/adminPanelAuth';
import {
  getRuntimeLlmMode,
  getRuntimeSimTargetMs,
  isSimulatorPaused,
  setRuntimeLlmMode,
  setRuntimeSimTargetMs,
  setSimulatorPaused,
} from '../server/runtimeControls';
import { resolveKeepAliveConfig } from '../server/services/keepAlive';
import { checkBlocklist } from '../server/services/moderation';
import { isDuplicateTitle, requeueFallbackNews } from '../server/services/newsService';
import { checkRateLimit, resetMemoryRateLimits } from '../server/services/rateLimit';
import { runGlobalRetention } from '../server/services/retention';
import { isWsOriginAllowed } from '../server/ws/hub';

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
  resetMemoryRateLimits();
});

describe('isFeedPollerWorker', () => {
  it('runs on single process and worker #0 only in cluster mode', () => {
    delete process.env.KB_CLUSTER_WORKERS;
    delete process.env.KB_WORKER_INDEX;
    expect(isFeedPollerWorker()).toBe(true);

    process.env.KB_CLUSTER_WORKERS = '1';
    process.env.KB_WORKER_INDEX = '0';
    expect(isFeedPollerWorker()).toBe(true);

    process.env.KB_WORKER_INDEX = '1';
    expect(isFeedPollerWorker()).toBe(false);
  });
});

describe('isWsOriginAllowed', () => {
  it('allows empty Origin, same-host, PUBLIC_URL, and WS_ALLOW_ORIGINS; blocks others', () => {
    process.env.PUBLIC_URL = 'https://live.example.com';
    process.env.WS_ALLOW_ORIGINS = 'https://staging.example.com, https://admin.example.com';

    expect(isWsOriginAllowed(undefined, 'live.example.com')).toBe(true);
    expect(isWsOriginAllowed('', 'live.example.com')).toBe(true);
    expect(isWsOriginAllowed('https://live.example.com', 'live.example.com')).toBe(true);
    expect(isWsOriginAllowed('http://localhost:3000', 'localhost:3000')).toBe(true);
    expect(isWsOriginAllowed('https://staging.example.com', 'live.example.com')).toBe(true);
    expect(isWsOriginAllowed('https://evil.example.net', 'live.example.com')).toBe(false);
    expect(isWsOriginAllowed('not-a-url', 'live.example.com')).toBe(false);
  });
});

describe('moderation Layer-1 hardening', () => {
  it('catches NFKC full-width, zero-width, and spaced single-letter obfuscation', () => {
    expect(checkBlocklist('you are an i\u200Bd\u200Biot').blocked).toBe(true);
    expect(checkBlocklist('ｉｄｉｏｔ').blocked).toBe(true);
    expect(checkBlocklist('f u c k you').blocked).toBe(true);
    expect(checkBlocklist('i d i o t').blocked).toBe(true);
    expect(checkBlocklist('k i l l   y o u r s e l f').blocked).toBe(true);
  });

  it('keeps ordinary cricket banter unblocked', () => {
    expect(checkBlocklist('What a terrible shot!').blocked).toBe(false);
    expect(checkBlocklist('Umpire is blind today lol').blocked).toBe(false);
    expect(checkBlocklist('We are losing this choked over').blocked).toBe(false);
  });
});

describe('cross-source news deduplication & fallback requeue', () => {
  it('detects near-identical headlines across sources without merging distinct stories', () => {
    expect(
      isDuplicateTitle(
        'Australia stumble on rain-marred opening day at the MCG',
        'Australia stumble on rain-marred opening day at MCG',
      ),
    ).toBe(true);
    expect(
      isDuplicateTitle(
        'India beat Australia by six wickets in Boxing Day Test',
        'India clinch thrilling Boxing Day Test series against England',
      ),
    ).toBe(false);
  });

  it('requeueFallbackNews is a no-op under the mock provider', async () => {
    expect(await requeueFallbackNews()).toBe(0);
  });
});

describe('SingleFlightCache markStaleServed', () => {
  it('increments staleServed when called from peek SWR path', () => {
    const cache = new SingleFlightCache<string>({ freshMs: 100, staleMs: 1000 });
    cache.markStaleServed();
    cache.markStaleServed();
    expect(cache.getStats().staleServed).toBe(2);
  });
});

describe('checkRateLimit', () => {
  it('enforces sliding window and returns retryAfterSeconds', async () => {
    const t0 = 1_000_000;
    expect((await checkRateLimit({ key: 'test:rl', limit: 2, windowMs: 10_000, now: t0 })).allowed).toBe(true);
    expect((await checkRateLimit({ key: 'test:rl', limit: 2, windowMs: 10_000, now: t0 + 100 })).allowed).toBe(true);
    const blocked = await checkRateLimit({ key: 'test:rl', limit: 2, windowMs: 10_000, now: t0 + 200 });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect((await checkRateLimit({ key: 'test:rl', limit: 2, windowMs: 10_000, now: t0 + 10_500 })).allowed).toBe(true);
  });
});

describe('runGlobalRetention', () => {
  it('prunes old completed live_matches and old moderation_events while keeping live/recent rows', async () => {
    await query(
      `INSERT INTO live_matches (id, source, source_id, state, status, payload, updated_at)
       VALUES
         ('test-old-done', 'cricbuzz', '90001', 'Complete', 'Done', '{"stateGroup":"completed"}'::jsonb, now() - interval '10 days'),
         ('test-fresh-done', 'cricbuzz', '90002', 'Complete', 'Done', '{"stateGroup":"completed"}'::jsonb, now() - interval '1 day'),
         ('test-old-live', 'cricbuzz', '90003', 'In Progress', 'Live', '{"stateGroup":"live"}'::jsonb, now() - interval '10 days')
       ON CONFLICT (id) DO NOTHING`,
    );
    await query(
      `INSERT INTO moderation_events (match_id, source, category, created_at)
       VALUES ('demo', 'blocklist', 'abuse', now() - interval '45 days'),
              ('demo', 'blocklist', 'abuse', now() - interval '2 days')`,
    );

    try {
      await runGlobalRetention();
      const rows = await query<{ id: string }>(
        `SELECT id FROM live_matches WHERE id IN ('test-old-done', 'test-fresh-done', 'test-old-live') ORDER BY id`,
      );
      expect(rows.rows.map((r) => r.id)).toEqual(['test-fresh-done', 'test-old-live']);

      const modRows = await query<{ count: string }>(
        `SELECT count(*)::text AS count FROM moderation_events WHERE created_at < now() - interval '30 days'`,
      );
      expect(Number(modRows.rows[0]?.count ?? 0)).toBe(0);
    } finally {
      await query(`DELETE FROM live_matches WHERE id IN ('test-old-done', 'test-fresh-done', 'test-old-live')`);
      await query(`DELETE FROM moderation_events WHERE match_id = 'demo' AND source = 'blocklist'`);
    }
  });
});

describe('resolveKeepAliveConfig', () => {
  it('auto-enables in production for HTTPS PUBLIC_URL at 4 min interval and respects opt-out', () => {
    const prod = resolveKeepAliveConfig({
      NODE_ENV: 'production',
      PUBLIC_URL: 'https://krikbuzz-aqtn.onrender.com',
    });
    expect(prod).toEqual({
      enabled: true,
      url: 'https://krikbuzz-aqtn.onrender.com/api/health',
      intervalMs: 240_000,
    });

    const disabled = resolveKeepAliveConfig({
      NODE_ENV: 'production',
      PUBLIC_URL: 'https://krikbuzz-aqtn.onrender.com',
      KEEP_ALIVE_ENABLED: 'false',
    });
    expect(disabled.enabled).toBe(false);

    const dev = resolveKeepAliveConfig({
      NODE_ENV: 'development',
      PUBLIC_URL: 'http://localhost:3000',
    });
    expect(dev.enabled).toBe(false);

    const custom = resolveKeepAliveConfig({
      NODE_ENV: 'production',
      PUBLIC_URL: 'https://krikbuzz-aqtn.onrender.com',
      KEEP_ALIVE_INTERVAL_MS: '180000',
    });
    expect(custom.intervalMs).toBe(180_000);
  });
});

describe('admin panel auth & runtimeControls', () => {
  it('verifies env credentials and signs/verifies HttpOnly session cookies', () => {
    process.env.ADMIN_PANEL_USERNAME = 'pranav1632';
    process.env.ADMIN_PANEL_PASSWORD = 'TestPanelPassword123!';

    expect(verifyAdminPanelCredentials('pranav1632', 'TestPanelPassword123!')).toBe(true);
    expect(verifyAdminPanelCredentials('pranav1632', 'wrong')).toBe(false);
    expect(verifyAdminPanelCredentials('other', 'TestPanelPassword123!')).toBe(false);

    const value = createAdminPanelCookieValue('pranav1632');
    const cookieHeader = buildAdminPanelSetCookie(value).split(';')[0];
    const okReq = new Request('http://localhost:3000/api/admin/status', {
      headers: { cookie: cookieHeader },
    });
    expect(readAdminPanelSession(okReq)).toEqual({ username: 'pranav1632' });

    const tamperedReq = new Request('http://localhost:3000/api/admin/status', {
      headers: { cookie: `${cookieHeader}tampered` },
    });
    expect(readAdminPanelSession(tamperedReq)).toBeNull();
  });

  it('overrides LLM mode, cadence, and pause state cleanly and resets to env', () => {
    setRuntimeLlmMode('mock');
    expect(getRuntimeLlmMode()).toBe('mock');
    setRuntimeSimTargetMs(60_000);
    expect(getRuntimeSimTargetMs()).toBe(60_000);
    setRuntimeSimTargetMs(2000);
    expect(getRuntimeSimTargetMs()).toBe(2000);
    setSimulatorPaused(true);
    expect(isSimulatorPaused()).toBe(true);

    setRuntimeLlmMode(null);
    setRuntimeSimTargetMs(null);
    setSimulatorPaused(false);
    expect(isSimulatorPaused()).toBe(false);
  });
});
