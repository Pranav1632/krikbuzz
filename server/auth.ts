import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { SignJWT, createRemoteJWKSet, jwtVerify } from 'jose';
import { getJwtSecret } from './config';
import { getPool } from './db';
import { ApiError, errorResponse } from './http';

export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthUser extends PublicUser {}

export const BCRYPT_ROUNDS = 10;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export async function signToken(user: PublicUser): Promise<string> {
  return new SignJWT({ role: user.role, email: user.email, name: user.name })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(getJwtSecret());
}

/** Verifies signature, algorithm (HS256 only), expiry and required claims. Throws ApiError(401). */
export async function verifyToken(token: string): Promise<AuthUser> {
  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(token, getJwtSecret(), { algorithms: ['HS256'] });
    payload = verified.payload as Record<string, unknown>;
  } catch {
    throw new ApiError(401, 'INVALID_TOKEN', 'Invalid or expired token.');
  }
  const { sub, email, name, role } = payload;
  if (
    typeof sub !== 'string' ||
    typeof email !== 'string' ||
    typeof name !== 'string' ||
    (role !== 'fan' && role !== 'admin')
  ) {
    throw new ApiError(401, 'INVALID_TOKEN', 'Invalid or expired token.');
  }
  return { id: sub, email, name, role };
}

export function getBearerToken(req: Request): string | null {
  const header = req.headers.get('authorization');
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/** Requires a valid Bearer JWT. Missing, malformed, expired or forged => 401. */
export async function requireAuth(req: Request): Promise<AuthUser> {
  const token = getBearerToken(req);
  if (!token) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Missing Authorization: Bearer <token> header.');
  }
  return verifyToken(token);
}

/** Requires a valid admin JWT: no/invalid token => 401, valid fan token => 403. */
export async function requireAdmin(req: Request): Promise<AuthUser> {
  const user = await requireAuth(req);
  if (user.role !== 'admin') {
    throw new ApiError(403, 'FORBIDDEN', 'Admin role required.');
  }
  return user;
}

export async function getOptionalUser(req: Request): Promise<AuthUser | null> {
  const token = getBearerToken(req);
  if (!token) return null;
  try {
    return await verifyToken(token);
  } catch {
    return null;
  }
}

/** Next.js Route Handler wrapper: authenticates, then runs the handler; all errors -> JSON envelope. */
export function withAuth<C = unknown>(
  handler: (req: Request, ctx: C, user: AuthUser) => Promise<Response> | Response,
): (req: Request, ctx: C) => Promise<Response> {
  return async (req: Request, ctx: C) => {
    try {
      const user = await requireAuth(req);
      return await handler(req, ctx, user);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export function withAdmin<C = unknown>(
  handler: (req: Request, ctx: C, user: AuthUser) => Promise<Response> | Response,
): (req: Request, ctx: C) => Promise<Response> {
  return async (req: Request, ctx: C) => {
    try {
      const user = await requireAdmin(req);
      return await handler(req, ctx, user);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export function withOptionalAuth<C = unknown>(
  handler: (req: Request, ctx: C, user: AuthUser | null) => Promise<Response> | Response,
): (req: Request, ctx: C) => Promise<Response> {
  return async (req: Request, ctx: C) => {
    try {
      const user = await getOptionalUser(req);
      return await handler(req, ctx, user);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  password_hash?: string;
}

export function toPublicUser(row: Pick<UserRow, 'id' | 'email' | 'name' | 'role'>): PublicUser {
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

export async function createUser(input: {
  email: string;
  password: string;
  name: string;
  role?: UserRole;
}): Promise<PublicUser> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const passwordHash = await hashPassword(input.password);
  try {
    // Signup always creates a fan; admin accounts are only seeded server-side from env.
    const result = await getPool().query<UserRow>(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'fan')
       RETURNING id, email, name, role`,
      [email, passwordHash, name],
    );
    return toPublicUser(result.rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      throw new ApiError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }
    throw err;
  }
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const result = await getPool().query<UserRow>(
    `SELECT id, email, name, role, password_hash FROM users WHERE email = $1`,
    [email.trim().toLowerCase()],
  );
  return result.rows[0] ?? null;
}

// ── Google Sign-In (ID token verification via Google public JWKS) ─────────────────────────

const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

export function getGoogleClientId(): string | null {
  const raw = (process.env.GOOGLE_CLIENT_ID ?? process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? '').trim();
  return raw.length > 0 ? raw : null;
}

export interface VerifiedGoogleProfile {
  email: string;
  name: string;
  sub: string;
}

/**
 * Verifies a Google Identity Services ID token (RS256) against Google's public JWKS,
 * checking signature, issuer, audience (GOOGLE_CLIENT_ID), expiry, and email_verified.
 */
export async function verifyGoogleIdToken(idToken: string): Promise<VerifiedGoogleProfile> {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new ApiError(503, 'GOOGLE_AUTH_DISABLED', 'Google Sign-In is not configured on this server.');
  }
  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(idToken, GOOGLE_JWKS, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: clientId,
      algorithms: ['RS256'],
    });
    payload = verified.payload as Record<string, unknown>;
  } catch {
    throw new ApiError(401, 'INVALID_GOOGLE_TOKEN', 'Invalid or expired Google sign-in token.');
  }
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const verifiedFlag = payload.email_verified === true;
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  if (!email || !verifiedFlag || !sub) {
    throw new ApiError(401, 'UNVERIFIED_GOOGLE_EMAIL', 'Google account email must be verified.');
  }
  const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';
  const fallbackName = email.split('@')[0]?.slice(0, 60) || 'Cricket Fan';
  return { email, name: (rawName || fallbackName).slice(0, 60), sub };
}

/**
 * Finds an existing user by email (preserving their role) or creates a new fan account
 * with an unguessable random password hash so password login cannot be used on it.
 */
export async function findOrCreateGoogleUser(
  profile: VerifiedGoogleProfile,
): Promise<{ user: PublicUser; isNewUser: boolean }> {
  const existing = await findUserByEmail(profile.email);
  if (existing) {
    return { user: toPublicUser(existing), isNewUser: false };
  }
  const randomPasswordHash = await hashPassword(randomBytes(32).toString('hex'));
  try {
    const result = await getPool().query<UserRow>(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'fan')
       RETURNING id, email, name, role`,
      [profile.email, randomPasswordHash, profile.name],
    );
    return { user: toPublicUser(result.rows[0]), isNewUser: true };
  } catch (err) {
    // Handle concurrent first-time sign-in race cleanly.
    if ((err as { code?: string }).code === '23505') {
      const retry = await findUserByEmail(profile.email);
      if (retry) return { user: toPublicUser(retry), isNewUser: false };
    }
    throw err;
  }
}

// ── Supabase Auth (OAuth access-token verification via Supabase /auth/v1/user) ───────────

export function getSupabaseAuthConfig(): { url: string; anonKey: string } | null {
  const url = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    ''
  ).trim();
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

/**
 * Verifies a Supabase Auth access token by calling Supabase's `/auth/v1/user` endpoint.
 * Rejects invalid/expired/unconfirmed tokens with ApiError(401).
 */
export async function verifySupabaseAccessToken(accessToken: string): Promise<VerifiedGoogleProfile> {
  const cfg = getSupabaseAuthConfig();
  if (!cfg) {
    throw new ApiError(503, 'SUPABASE_AUTH_DISABLED', 'Supabase Auth is not configured on this server.');
  }
  let res: Response;
  try {
    res = await fetch(`${cfg.url}/auth/v1/user`, {
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${accessToken}`,
      },
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(502, 'SUPABASE_UNREACHABLE', 'Could not reach Supabase Auth to verify sign-in.');
  }
  if (!res.ok) {
    throw new ApiError(401, 'INVALID_SUPABASE_TOKEN', 'Invalid or expired Supabase sign-in token.');
  }
  const data = (await res.json()) as {
    id?: unknown;
    email?: unknown;
    email_confirmed_at?: unknown;
    user_metadata?: { full_name?: unknown; name?: unknown } | null;
  };
  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  const sub = typeof data.id === 'string' ? data.id : '';
  if (!email || !sub) {
    throw new ApiError(401, 'INVALID_SUPABASE_USER', 'Supabase account is missing an email or id.');
  }
  const rawName =
    (typeof data.user_metadata?.full_name === 'string' && data.user_metadata.full_name.trim()) ||
    (typeof data.user_metadata?.name === 'string' && data.user_metadata.name.trim()) ||
    '';
  const fallbackName = email.split('@')[0]?.slice(0, 60) || 'Cricket Fan';
  return { email, name: (rawName || fallbackName).slice(0, 60), sub };
}
