import { getPool } from '@/server/db';
import { seedDatabase } from '@/server/services/seed';
import * as loginRoute from '@/app/api/auth/login/route';
import * as signupRoute from '@/app/api/auth/signup/route';
import type { AuthUser } from '@/server/auth';
import type { WireBall } from '@/server/services/ballMapper';
import type { MatchDetail } from '@/server/services/matchService';

export interface Ctx {
  params: Promise<{ id: string }>;
}

/** Route context for a dynamic `[id]` segment. */
export function ctx(id: string): Ctx {
  return { params: Promise.resolve({ id }) };
}

export interface ReqOptions {
  method?: string;
  body?: unknown;
  /** Raw body string (takes precedence over `body`, for malformed JSON tests). */
  rawBody?: string;
  token?: string | null;
  headers?: Record<string, string>;
}

export function jsonReq(url: string, opts: ReqOptions = {}): Request {
  const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = opts.rawBody;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  return new Request(`http://localhost${url}`, {
    method: opts.method ?? (body !== undefined ? 'POST' : 'GET'),
    headers,
    body,
  });
}

export async function readJson<T = unknown>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** Wipes all app tables and re-seeds the demo match + test users. */
export async function resetDb(): Promise<void> {
  await getPool().query(
    `TRUNCATE TABLE
       balls, predictions, leaderboard_totals, chat_messages, moderation_events,
       innings_summaries, push_subscriptions, match_state, matches, users
     RESTART IDENTITY CASCADE`,
  );
  await seedDatabase();
}

export interface FullAuth {
  token: string;
  user: AuthUser;
}

export async function loginAs(email: string, password: string): Promise<FullAuth> {
  const res = await loginRoute.POST(jsonReq('/api/auth/login', { body: { email, password } }));
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`);
  return readJson<FullAuth>(res);
}

let nextTestFanIp = 1;

export async function signupFan(tag: string, name = 'Test Fan'): Promise<FullAuth> {
  const email = `${tag}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@test.local`;
  const ip = `198.51.100.${((nextTestFanIp++ - 1) % 250) + 1}`;
  const res = await signupRoute.POST(
    jsonReq('/api/auth/signup', {
      body: { email, password: 'Passw0rd!', name },
      headers: { 'x-forwarded-for': ip },
    }),
  );
  if (res.status !== 201) throw new Error(`signup failed for ${email}: ${res.status}`);
  return readJson<FullAuth>(res);
}

export async function adminAuth(): Promise<FullAuth> {
  return loginAs(process.env.ADMIN_EMAIL as string, process.env.ADMIN_PASSWORD as string);
}

export function apiErrorMessage(body: unknown): string {
  return typeof (body as { message?: unknown })?.message === 'string'
    ? ((body as { message: string }).message)
    : '';
}

export function apiErrorCode(body: unknown): string {
  return typeof (body as { error?: unknown })?.error === 'string'
    ? ((body as { error: string }).error)
    : '';
}

export async function waitFor<T>(
  probe: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  { timeoutMs = 5000, intervalMs = 30 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<T> {
  const start = Date.now();
  let last: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms${last ? `: ${String(last)}` : ''}`);
}

export async function setMatchState(matchId: string, state: unknown): Promise<void> {
  await getPool().query(`UPDATE match_state SET state = $2::jsonb WHERE match_id = $1`, [
    matchId,
    JSON.stringify(state),
  ]);
}

export type { WireBall, MatchDetail };
