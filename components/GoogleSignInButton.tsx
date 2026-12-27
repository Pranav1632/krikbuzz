'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiClientError, getGoogleAuthConfig, loginWithGoogle, type AuthResponse } from '@/lib/api';

interface GoogleCredentialResponse {
  credential?: string;
}

interface GoogleAccountsId {
  initialize(config: {
    client_id: string;
    callback: (response: GoogleCredentialResponse) => void;
    auto_select?: boolean;
  }): void;
  renderButton(
    parent: HTMLElement,
    options: {
      theme?: 'outline' | 'filled_blue' | 'filled_black';
      size?: 'large' | 'medium' | 'small';
      text?: 'signin_with' | 'signup_with' | 'continue_with';
      shape?: 'rectangular' | 'pill';
      width?: number;
    },
  ): void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId } };
  }
}

const GIS_SRC = 'https://accounts.google.com/gsi/client';

interface GoogleSignInButtonProps {
  mode: 'login' | 'signup';
  disabled?: boolean;
  onAuthenticated: (auth: AuthResponse) => void;
  onError: (message: string) => void;
}

/**
 * Continue with Google button supporting BOTH:
 *  1) Direct Google Identity Services (when GOOGLE_CLIENT_ID is set)
 *  2) Supabase Auth Google OAuth redirect (when SUPABASE_URL + SUPABASE_ANON_KEY are set)
 */
export function GoogleSignInButton({ mode, disabled, onAuthenticated, onError }: GoogleSignInButtonProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [config, setConfig] = useState<{
    mode: 'google' | 'supabase' | 'none';
    clientId: string | null;
    supabaseUrl: string | null;
  }>({ mode: 'none', clientId: null, supabaseUrl: null });
  const [loading, setLoading] = useState(false);

  const authCbRef = useRef(onAuthenticated);
  const errCbRef = useRef(onError);
  authCbRef.current = onAuthenticated;
  errCbRef.current = onError;

  useEffect(() => {
    let active = true;
    void getGoogleAuthConfig()
      .then((cfg) => {
        if (active && cfg.enabled) {
          setConfig({ mode: cfg.mode, clientId: cfg.clientId, supabaseUrl: cfg.supabaseUrl });
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (config.mode !== 'google' || !config.clientId || !containerRef.current) return;
    let cancelled = false;

    const render = () => {
      if (cancelled || !containerRef.current || !config.clientId) return;
      const gid = window.google?.accounts?.id;
      if (!gid) return;
      gid.initialize({
        client_id: config.clientId,
        callback: (res) => {
          const token = res.credential;
          if (!token) {
            errCbRef.current('Google sign-in was cancelled — please try again.');
            return;
          }
          setLoading(true);
          void loginWithGoogle(token)
            .then((auth) => authCbRef.current(auth))
            .catch((err) => {
              const msg =
                err instanceof ApiClientError
                  ? err.message
                  : 'Google sign-in failed. Please try again.';
              errCbRef.current(msg);
            })
            .finally(() => setLoading(false));
        },
      });
      containerRef.current.innerHTML = '';
      gid.renderButton(containerRef.current, {
        theme: 'outline',
        size: 'large',
        text: mode === 'signup' ? 'signup_with' : 'continue_with',
        shape: 'rectangular',
        width: 340,
      });
    };

    if (window.google?.accounts?.id) {
      render();
      return () => {
        cancelled = true;
      };
    }

    let script = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`);
    const onLoad = () => render();
    if (!script) {
      script = document.createElement('script');
      script.src = GIS_SRC;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
    script.addEventListener('load', onLoad);
    return () => {
      cancelled = true;
      script?.removeEventListener('load', onLoad);
    };
  }, [config.clientId, config.mode, mode]);

  if (config.mode === 'none') return null;

  function startSupabaseGoogleOAuth() {
    if (!config.supabaseUrl) return;
    setLoading(true);
    const redirectTo = window.location.origin + window.location.pathname;
    window.location.href = `${config.supabaseUrl}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTo)}`;
  }

  return (
    <div className="mt-4">
      <div className="relative flex items-center py-1">
        <div className="flex-grow border-t border-line" />
        <span className="mx-3 shrink-0 text-[12px] font-medium text-slate-500">or</span>
        <div className="flex-grow border-t border-line" />
      </div>

      {config.mode === 'google' ? (
        <div
          className={`mt-2 flex min-h-[44px] justify-center ${loading || disabled ? 'pointer-events-none opacity-60' : ''}`}
          ref={containerRef}
          aria-label="Continue with Google"
        />
      ) : (
        <button
          type="button"
          disabled={loading || disabled}
          onClick={startSupabaseGoogleOAuth}
          className="mt-2 flex h-11 w-full items-center justify-center gap-2.5 rounded-md border border-line bg-white px-4 text-sm font-semibold text-ink transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden>
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
          </svg>
          {loading ? 'Redirecting to Google…' : mode === 'signup' ? 'Sign up with Google' : 'Continue with Google'}
        </button>
      )}
    </div>
  );
}
