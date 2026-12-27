// Lightweight keep-alive ping for PaaS free tiers (e.g. Render) that sleep after 15 min idle.
//
// Pings `${PUBLIC_URL}/api/health` every 4 minutes (KEEP_ALIVE_INTERVAL_MS, default 240_000 ms).
// Enabled automatically in production when PUBLIC_URL is an https:// URL (unless
// KEEP_ALIVE_ENABLED=false), or explicitly whenever KEEP_ALIVE_ENABLED=true.
// Only runs on the single process / cluster worker #0 and never throws.
//
// Note: some PaaS routers ignore same-origin self-pings; pair with a free external uptime ping
// (e.g. cron-job.org / UptimeRobot every 10 min) for guaranteed zero sleep.

export const DEFAULT_KEEP_ALIVE_INTERVAL_MS = 4 * 60 * 1000;
const MIN_INTERVAL_MS = 60_000;
const MAX_INTERVAL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface KeepAliveConfig {
  enabled: boolean;
  url: string | null;
  intervalMs: number;
}

export interface KeepAliveHandle {
  stop: () => void;
}

export function resolveKeepAliveConfig(env: NodeJS.ProcessEnv = process.env): KeepAliveConfig {
  const flag = (env.KEEP_ALIVE_ENABLED ?? '').trim().toLowerCase();
  const explicitUrl = (env.KEEP_ALIVE_URL ?? '').trim();
  const publicUrl = (env.PUBLIC_URL ?? '').trim();
  const rawBase = explicitUrl || publicUrl;

  let url: string | null = null;
  if (rawBase) {
    try {
      const parsed = new URL(rawBase);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        url = explicitUrl
          ? parsed.toString()
          : `${parsed.origin}/api/health`;
      }
    } catch {
      url = null;
    }
  }

  const rawInterval = Number(env.KEEP_ALIVE_INTERVAL_MS ?? DEFAULT_KEEP_ALIVE_INTERVAL_MS);
  const intervalMs = Number.isFinite(rawInterval)
    ? Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(rawInterval)))
    : DEFAULT_KEEP_ALIVE_INTERVAL_MS;

  if (flag === 'false' || flag === '0') {
    return { enabled: false, url, intervalMs };
  }
  if (env.NODE_ENV === 'test') {
    return { enabled: false, url, intervalMs };
  }
  const autoHttps = env.NODE_ENV === 'production' && Boolean(url?.startsWith('https://'));
  const enabled = Boolean(url) && (flag === 'true' || flag === '1' || autoHttps);
  return { enabled, url, intervalMs };
}

export function startKeepAlive(): KeepAliveHandle | null {
  const config = resolveKeepAliveConfig();
  if (!config.enabled || !config.url) return null;

  const targetUrl = config.url;
  const ping = async (): Promise<void> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    timer.unref?.();
    try {
      const res = await fetch(targetUrl, {
        method: 'GET',
        headers: { 'user-agent': 'krikbuzz-keepalive/1.0' },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        console.warn(`[keepalive] ${targetUrl} -> HTTP ${res.status}`);
      }
    } catch (err) {
      console.warn('[keepalive] ping failed:', err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
    }
  };

  const interval = setInterval(() => void ping(), config.intervalMs);
  interval.unref?.();
  console.log(`[keepalive] started · pinging ${targetUrl} every ${Math.round(config.intervalMs / 1000)} s`);

  return {
    stop: () => {
      clearInterval(interval);
    },
  };
}
