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

export function getSimTargetMs(): number {
  const raw = Number(process.env.SIM_TARGET_MS ?? 2000);
  if (!Number.isFinite(raw)) return 2000;
  // Never let configuration break the "at least one ball every 3 s" contract.
  return Math.min(2300, Math.max(500, raw));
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
