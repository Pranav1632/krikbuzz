import { ZodError } from 'zod';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers?: Record<string, string>;
  readonly details?: unknown;

  constructor(
    status: number,
    code: string,
    message?: string,
    opts?: { headers?: Record<string, string>; details?: unknown },
  ) {
    super(message ?? code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.headers = opts?.headers;
    this.details = opts?.details;
  }
}

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export function json(data: unknown, init?: { status?: number; headers?: Record<string, string> }): Response {
  return Response.json(data, {
    status: init?.status ?? 200,
    headers: { ...NO_STORE, ...(init?.headers ?? {}) },
  });
}

export function messageFromZod(err: ZodError): string {
  const issue = err.issues[0];
  if (!issue) return 'Invalid request.';
  const path = issue.path.length > 0 ? issue.path.join('.') : 'body';
  return `${path}: ${issue.message}`;
}

export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    return Response.json(
      {
        error: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
      {
        status: err.status,
        headers: { ...NO_STORE, ...(err.headers ?? {}) },
      },
    );
  }
  if (err instanceof ZodError) {
    return Response.json(
      { error: 'VALIDATION_ERROR', message: messageFromZod(err) },
      { status: 400, headers: NO_STORE },
    );
  }
  console.error('[api] unhandled error:', err);
  return Response.json(
    { error: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
    { status: 500, headers: NO_STORE },
  );
}

/** Run a route body and convert thrown errors into consistent JSON error envelopes. */
export async function handle(fn: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Best-effort client IP for rate limiting. Behind Caddy/any reverse proxy the first
 * X-Forwarded-For hop is the client; X-Real-IP is the fallback. Values are normalised to a
 * compact key-safe token so IPv6 colons cannot collide with key separators.
 */
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return normalizeClientIp(first);
  }
  const real = req.headers.get('x-real-ip')?.trim();
  if (real) return normalizeClientIp(real);
  return 'unknown';
}

function normalizeClientIp(raw: string): string {
  let value = raw.trim().toLowerCase();
  if (value.startsWith('::ffff:')) value = value.slice(7);
  value = value.replace(/^\[|\]$/g, '').slice(0, 64);
  const cleaned = value.replace(/[^a-z0-9._-]/g, '_');
  return cleaned || 'unknown';
}

export async function readJsonBody(req: Request): Promise<unknown> {
  const raw = await req.text();
  if (!raw.trim()) {
    throw new ApiError(400, 'INVALID_BODY', 'Request body is required (JSON).');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
}
