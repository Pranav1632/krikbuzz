// Client-side first-party cookie manager for consent, anonymous visitor telemetry, country feed,
// and quick loved-match caching. Never stores passwords or tokens in cookies.

import { normalizeCountryCode, parseLocaleCountry } from './country';

export const COOKIE_CONSENT = 'kb_consent';
export const COOKIE_VISITOR = 'kb_vid';
export const COOKIE_COUNTRY = 'kb_country';
export const COOKIE_LOVED = 'kb_loved_matches';
export const AUTH_STORAGE_KEY = 'krikbuzz.auth.v1';

const MAX_AGE_SEC = 180 * 24 * 60 * 60; // 180 days

export type ConsentValue = 'all' | 'essential' | null;

export function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

export function writeCookie(name: string, value: string, maxAgeSec = MAX_AGE_SEC): void {
  if (typeof document === 'undefined') return;
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${secure}`;
}

export function deleteCookie(name: string): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
}

export function getConsent(): ConsentValue {
  const val = readCookie(COOKIE_CONSENT);
  if (val === 'all' || val === 'essential') return val;
  return null;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function setConsent(choice: 'all' | 'essential'): void {
  writeCookie(COOKIE_CONSENT, choice);
  if (choice === 'all') {
    if (!readCookie(COOKIE_VISITOR)) writeCookie(COOKIE_VISITOR, makeUuid());
    if (!readCookie(COOKIE_COUNTRY)) {
      const guessed = parseLocaleCountry(typeof navigator !== 'undefined' ? navigator.language : null);
      if (guessed !== 'ZZ') writeCookie(COOKIE_COUNTRY, guessed);
    }
  } else {
    deleteCookie(COOKIE_VISITOR);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kb-consent-changed', { detail: choice }));
  }
}

export function getVisitorId(): string | null {
  if (getConsent() !== 'all') return null;
  let vid = readCookie(COOKIE_VISITOR);
  if (!vid) {
    vid = makeUuid();
    writeCookie(COOKIE_VISITOR, vid);
  }
  return vid;
}

export function getPreferredCountry(): string {
  const cookieVal = normalizeCountryCode(readCookie(COOKIE_COUNTRY));
  if (cookieVal !== 'ZZ') return cookieVal;
  if (typeof navigator !== 'undefined') {
    return parseLocaleCountry(navigator.language);
  }
  return 'ZZ';
}

export function setPreferredCountry(code: string): string {
  const norm = normalizeCountryCode(code);
  if (norm === 'ZZ') deleteCookie(COOKIE_COUNTRY);
  else writeCookie(COOKIE_COUNTRY, norm);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kb-country-changed', { detail: norm }));
  }
  return norm;
}

export function readLovedMatchesCookie(): Set<string> {
  const raw = readCookie(COOKIE_LOVED);
  if (!raw) return new Set();
  return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
}

export function writeLovedMatchesCookie(ids: Set<string>): void {
  writeCookie(COOKIE_LOVED, Array.from(ids).slice(0, 80).join(','));
}

export function readStoredAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token?: unknown };
    return typeof parsed.token === 'string' && parsed.token.length > 10 ? parsed.token : null;
  } catch {
    return null;
  }
}

/** Sends a non-blocking analytics beacon ONLY when the user has accepted cookies. */
export function trackEvent(input: {
  eventType: 'page_view' | 'match_click' | 'match_love' | 'news_click' | 'ask_ai' | 'ai_commentary_enable';
  matchId?: string | null;
  matchLabel?: string | null;
  path?: string;
}): void {
  if (typeof window === 'undefined') return;
  if (getConsent() !== 'all') return;
  const visitorId = getVisitorId();
  const country = getPreferredCountry();
  const payload = {
    visitorId,
    eventType: input.eventType,
    matchId: input.matchId ?? null,
    matchLabel: input.matchLabel ?? null,
    country,
    path: input.path ?? window.location.pathname,
  };
  const body = JSON.stringify(payload);
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon('/api/analytics/track', blob);
      return;
    }
    void fetch('/api/analytics/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // telemetry must never interrupt UI
  }
}
