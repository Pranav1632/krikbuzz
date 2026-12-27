// Operator/demo control panel session auth for /admin.
// NOTE: This is intentionally separate from the Round 2 fan/admin JWT API contract (server/auth.ts).
// Do not evaluate this helper as part of the required Bearer JWT auth routes — it exists solely
// to protect the operator toggle panel (/admin) using credentials supplied via environment vars.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { getJwtSecret } from './config';
import { ApiError } from './http';

export const ADMIN_PANEL_COOKIE = 'kb_admin_panel';
const SESSION_TTL_SEC = 12 * 60 * 60;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function getPanelCredentials(): { username: string; password: string } | null {
  const username = (process.env.ADMIN_PANEL_USERNAME ?? 'pranav1632').trim();
  const password = (process.env.ADMIN_PANEL_PASSWORD ?? process.env.ADMIN_PASSWORD ?? '').trim();
  if (!username || !password) return null;
  return { username, password };
}

function signPayload(payloadB64: string): string {
  const key = createHmac('sha256', getJwtSecret()).update('krikbuzz-admin-panel-v1').digest();
  return createHmac('sha256', key).update(payloadB64).digest('base64url');
}

export function verifyAdminPanelCredentials(username: string, password: string): boolean {
  const creds = getPanelCredentials();
  if (!creds) {
    throw new ApiError(
      503,
      'ADMIN_PANEL_NOT_CONFIGURED',
      'Set ADMIN_PANEL_PASSWORD (or ADMIN_PASSWORD) in the server environment to enable /admin.',
    );
  }
  const userOk = constantTimeEquals(username.trim(), creds.username);
  const passOk = constantTimeEquals(password, creds.password);
  return userOk && passOk;
}

export function createAdminPanelCookieValue(username: string): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const payloadB64 = Buffer.from(JSON.stringify({ u: username, exp }), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

export function buildAdminPanelSetCookie(value: string): string {
  const secure = process.env.NODE_ENV === 'production' && (process.env.PUBLIC_URL ?? '').startsWith('https://');
  return `${ADMIN_PANEL_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secure ? '; Secure' : ''}`;
}

export function buildAdminPanelClearCookie(): string {
  return `${ADMIN_PANEL_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function readAdminPanelSession(req: Request): { username: string } | null {
  const cookieHeader = req.headers.get('cookie') ?? '';
  let rawToken: string | null = null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${ADMIN_PANEL_COOKIE}=`)) {
      rawToken = trimmed.slice(ADMIN_PANEL_COOKIE.length + 1);
      break;
    }
  }
  if (!rawToken) return null;
  const dot = rawToken.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = rawToken.slice(0, dot);
  const sig = rawToken.slice(dot + 1);
  if (!payloadB64 || !sig) return null;
  let expected: string;
  try {
    expected = signPayload(payloadB64);
  } catch {
    return null;
  }
  if (!constantTimeEquals(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      u?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.u !== 'string' || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { username: parsed.u };
  } catch {
    return null;
  }
}

export function requireAdminPanelSession(req: Request): { username: string } {
  const session = readAdminPanelSession(req);
  if (!session) {
    throw new ApiError(401, 'ADMIN_PANEL_UNAUTHORIZED', 'Please sign in to the operator panel.');
  }
  return session;
}
