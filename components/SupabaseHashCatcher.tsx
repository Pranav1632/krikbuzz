'use client';

import { useEffect } from 'react';
import { loginWithSupabaseToken } from '@/lib/api';
import { AUTH_STORAGE_KEY } from '@/lib/cookies';

/**
 * Picks up `#access_token=...` returned after Supabase Google OAuth redirect,
 * verifies & exchanges it via `POST /api/auth/supabase` for a standard Krikbuzz JWT,
 * strips the token from the URL bar, and notifies open components to refresh session state.
 */
export function SupabaseHashCatcher() {
  useEffect(() => {
    if (typeof window === 'undefined' || !window.location.hash.includes('access_token=')) return;
    const params = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = params.get('access_token');
    if (!accessToken) return;

    // Immediately remove sensitive token fragment from browser URL/history.
    window.history.replaceState(null, '', window.location.pathname + window.location.search);

    void loginWithSupabaseToken(accessToken)
      .then((auth) => {
        try {
          window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ token: auth.token, user: auth.user }));
        } catch {
          // ignore private-mode storage errors
        }
        window.dispatchEvent(new CustomEvent('kb-auth-changed', { detail: auth }));
        window.location.reload();
      })
      .catch(() => {
        // leave user signed out if token exchange failed
      });
  }, []);

  return null;
}
