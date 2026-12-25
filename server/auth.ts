import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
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
