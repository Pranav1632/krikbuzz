import { z } from 'zod';
import { BUCKETS } from './domain/cricket';

export const emailSchema = z
  .string({ error: 'Email is required.' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address.' }).max(254));

export const passwordSchema = z
  .string({ error: 'Password is required.' })
  .min(6, { error: 'Password must be at least 6 characters.' })
  .max(72, { error: 'Password must be at most 72 characters.' });

export const nameSchema = z
  .string({ error: 'Name is required.' })
  .trim()
  .min(1, { error: 'Name is required.' })
  .max(60, { error: 'Name must be at most 60 characters.' });

export const signupSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: nameSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string({ error: 'Password is required.' }).min(1, { error: 'Password is required.' }),
});

export const googleAuthSchema = z.object({
  idToken: z.string({ error: 'Google ID token is required.' }).trim().min(20, { error: 'Invalid Google token.' }).max(4096),
});

export const supabaseAuthSchema = z.object({
  accessToken: z.string({ error: 'Supabase access token is required.' }).trim().min(20, { error: 'Invalid Supabase token.' }).max(4096),
});

export const predictionSchema = z.object({
  innings: z
    .number({ error: 'innings must be 1 or 2.' })
    .int({ error: 'innings must be 1 or 2.' })
    .min(1, { error: 'innings must be 1 or 2.' })
    .max(2, { error: 'innings must be 1 or 2.' }),
  over: z
    .number({ error: 'over must be an integer from 0 to 19.' })
    .int({ error: 'over must be an integer from 0 to 19.' })
    .min(0, { error: 'over must be an integer from 0 to 19.' })
    .max(19, { error: 'over must be an integer from 0 to 19.' }),
  bucket: z.enum(BUCKETS, { error: 'bucket must be one of 0-5, 6-10, 11+.' }),
});

export const chatSchema = z.object({
  text: z.string({ error: 'text must be a string.' }),
});

export const askSchema = z.object({
  question: z
    .string({ error: 'question must be a string.' })
    .trim()
    .min(1, { error: 'Question is required.' })
    .max(300, { error: 'Question must be at most 300 characters.' }),
});

export const simulateSchema = z.object({
  count: z
    .number({ error: 'count must be an integer from 1 to 20.' })
    .int({ error: 'count must be an integer from 1 to 20.' })
    .min(1, { error: 'count must be an integer from 1 to 20.' })
    .max(20, { error: 'count must be an integer from 1 to 20.' })
    .optional(),
});

// Only real browser push services may be stored as notification targets. This prevents the
// server from being pointed at internal hosts (SSRF) when it later POSTs to the endpoint.
export const PUSH_ENDPOINT_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'notify.windows.com',
  'push.apple.com',
] as const;

function isBlockedPushHost(hostname: string): boolean {
  if (!hostname) return true;
  // IPv6 literal (loopback ::1, link-local fe80::/10, ULA fc00::/7, mapped IPv4, ...).
  if (hostname.includes(':')) return true;
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (hostname.endsWith('.local') || hostname.endsWith('.internal')) return true;
  // IPv4 literal: reject loopback, private, link-local, CGNAT, unspecified and reserved ranges.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (ipv4.slice(1).some((part) => Number(part) > 255)) return true;
    if (a === 0 || a === 10 || a === 127) return true; // unspecified / private / loopback
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 192 && b === 168) return true; // private
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast / reserved
    return true; // raw IP literals are never valid push service hostnames
  }
  if (/^\d+$/.test(hostname)) return true; // integer/hex-form IPv4 aliases are normalised by URL anyway
  return false;
}

/**
 * Validates a Web Push endpoint. Returns null when accepted, otherwise the validation error.
 * Requires https, rejects localhost/loopback/private/link-local hosts + IP literals and only
 * allows known browser push services (and their subdomains).
 */
export function validatePushEndpoint(value: string): string | null {
  if (!/^https:\/\/\S+$/i.test(value)) return 'endpoint must be an https URL.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'endpoint must be a valid https URL.';
  }
  if (url.protocol !== 'https:') return 'endpoint must be an https URL.';
  if (url.username || url.password) return 'endpoint must not include credentials.';
  let host = url.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  host = host.replace(/\.+$/, '');
  if (isBlockedPushHost(host)) return 'endpoint host is not allowed.';
  const allowed = PUSH_ENDPOINT_HOSTS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  if (!allowed) return 'endpoint host is not a supported push service.';
  return null;
}

export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string({ error: 'endpoint is required.' })
    .trim()
    .min(1, { error: 'endpoint is required.' })
    .max(2048, { error: 'endpoint is too long.' })
    .superRefine((value, ctx) => {
      const error = validatePushEndpoint(value);
      if (error) ctx.addIssue({ code: 'custom', message: error });
    }),
  keys: z.object({
    p256dh: z
      .string({ error: 'keys.p256dh is required.' })
      .trim()
      .min(1, { error: 'keys.p256dh is required.' })
      .max(512),
    auth: z
      .string({ error: 'keys.auth is required.' })
      .trim()
      .min(1, { error: 'keys.auth is required.' })
      .max(512),
  }),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z
    .string({ error: 'endpoint is required.' })
    .trim()
    .min(1, { error: 'endpoint is required.' })
    .max(2048),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type PredictionInput = z.infer<typeof predictionSchema>;
