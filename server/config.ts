// Central env accessors. Values are read lazily so tests and scripts can set env first.

export const INSTANCE_ID = `w-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters long.');
  }
  return new TextEncoder().encode(secret);
}

export const DEFAULT_SIM_TARGET_MS = 45_000;

export function getSimTargetMs(): number {
  const raw = Number(process.env.SIM_TARGET_MS ?? DEFAULT_SIM_TARGET_MS);
  if (!Number.isFinite(raw)) return DEFAULT_SIM_TARGET_MS;
  // Local/demo default: 45 s per ball => a 6-ball over takes ~4.5 minutes (calm product pace).
  // Round 2 brief expects at least one ball every <= 3 s: set SIM_TARGET_MS=2000
  // (deploy/env.production.example ships 2000). Clamped to [500, 60000] ms.
  return Math.min(60_000, Math.max(500, Math.round(raw)));
}

/**
 * Background upstream feed pollers (Cricbuzz live list + news desk) run once per deployment:
 * in a single process, or only on cluster worker #0. Route handlers on other workers still
 * serve/refresh their own read-through caches on demand.
 */
export function isFeedPollerWorker(): boolean {
  if (process.env.KB_CLUSTER_WORKERS !== '1') return true;
  return (process.env.KB_WORKER_INDEX ?? '0') === '0';
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function getPort(): number {
  const raw = Number(process.env.PORT ?? 3000);
  return Number.isFinite(raw) && raw > 0 ? raw : 3000;
}

export function getWebConcurrency(): number {
  const raw = Number(process.env.WEB_CONCURRENCY ?? 1);
  if (!Number.isFinite(raw)) return 1;
  return Math.min(8, Math.max(1, Math.floor(raw)));
}
