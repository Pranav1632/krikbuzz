'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Eye, EyeOff, Loader2, Lock, Mail, ShieldCheck, User, X } from 'lucide-react';
import { ApiClientError, login, signup, type AuthResponse } from '@/lib/api';
import { cn } from '@/lib/format';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (auth: AuthResponse) => void;
}

type Mode = 'login' | 'signup';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AuthModal({ open, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);

  // Reset transient state each time the modal opens; focus the first field.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setLoading(false);
    const timer = setTimeout(() => emailRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open, mode]);

  // Escape to close + lock background scroll while open.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !loading) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, loading, onClose]);

  if (!open) return null;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (loading) return;
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }
    if (mode === 'signup') {
      if (!name.trim()) {
        setError('Tell us your display name for the leaderboard.');
        return;
      }
      if (password.length < 6) {
        setError('Password must be at least 6 characters.');
        return;
      }
    }

    setLoading(true);
    setError(null);
    try {
      const res =
        mode === 'login'
          ? await login({ email: cleanEmail, password })
          : await signup({ email: cleanEmail, password, name: name.trim() });
      onAuthenticated(res);
      setPassword('');
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'EMAIL_EXISTS') {
          setError('An account with this email already exists — switch to Sign in.');
        } else if (err.status === 401) {
          setError('Invalid email or password. Check your details and try again.');
        } else {
          setError(err.message);
        }
      } else {
        setError('Network error — check your connection and try again.');
      }
    } finally {
      setLoading(false);
    }
  }

  function switchMode(next: Mode): void {
    if (loading || next === mode) return;
    setMode(next);
    setError(null);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/75 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !loading) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        className="relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-white/10 bg-[#0b1322] p-5 shadow-2xl shadow-black/60 sm:rounded-3xl sm:p-6"
      >
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-emerald-400/15 blur-3xl" />

        <button
          type="button"
          onClick={() => !loading && onClose()}
          className="absolute right-4 top-4 grid h-8 w-8 place-items-center rounded-full text-slate-400 transition hover:bg-white/5 hover:text-white"
          aria-label="Close sign in dialog"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>

        <div className="relative">
          <div className="flex items-center gap-2">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-emerald-300 via-teal-400 to-sky-500 text-base font-black text-slate-950">
              K
            </span>
            <div>
              <h2 id="auth-title" className="text-base font-bold tracking-tight text-white">
                {mode === 'login' ? 'Welcome back' : 'Join the crowd'}
              </h2>
              <p className="text-xs text-slate-400">
                {mode === 'login'
                  ? 'Sign in to predict overs and chat live.'
                  : 'Create a fan account to predict, chat and climb the board.'}
              </p>
            </div>
          </div>

          {/* Mode tabs */}
          <div className="mt-5 grid grid-cols-2 gap-1 rounded-full bg-black/30 p-1 ring-1 ring-white/10" role="tablist" aria-label="Account action">
            {(['login', 'signup'] as const).map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={mode === item}
                onClick={() => switchMode(item)}
                className={cn(
                  'rounded-full px-3 py-1.5 text-xs font-bold transition',
                  mode === item
                    ? 'bg-gradient-to-r from-emerald-300 to-teal-300 text-slate-950 shadow'
                    : 'text-slate-400 hover:text-slate-200',
                )}
              >
                {item === 'login' ? 'Sign in' : 'Create account'}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-3" noValidate>
            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-name" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Display name
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden />
                  <input
                    id="auth-name"
                    type="text"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="e.g. Priya S"
                    maxLength={60}
                    autoComplete="name"
                    className="w-full rounded-2xl bg-black/30 py-2.5 pl-10 pr-3 text-sm text-slate-100 placeholder:text-slate-500 ring-1 ring-white/10 transition focus:outline-none focus:ring-emerald-300/50"
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Email
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden />
                <input
                  id="auth-email"
                  ref={emailRef}
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  inputMode="email"
                  className="w-full rounded-2xl bg-black/30 py-2.5 pl-10 pr-3 text-sm text-slate-100 placeholder:text-slate-500 ring-1 ring-white/10 transition focus:outline-none focus:ring-emerald-300/50"
                />
              </div>
            </div>

            <div>
              <label htmlFor="auth-password" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={mode === 'signup' ? 'At least 6 characters' : 'Your password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  className="w-full rounded-2xl bg-black/30 py-2.5 pl-10 pr-11 text-sm text-slate-100 placeholder:text-slate-500 ring-1 ring-white/10 transition focus:outline-none focus:ring-emerald-300/50"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-slate-400 transition hover:bg-white/5 hover:text-slate-100"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-2xl bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200 ring-1 ring-rose-400/30"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                <p>{error}</p>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-300 to-teal-300 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {loading ? (mode === 'login' ? 'Signing in…' : 'Creating account…') : mode === 'login' ? 'Sign in' : 'Create fan account'}
            </button>
          </form>

          <p className="mt-4 flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-500">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden />
            <span>
              New accounts are fan accounts. Admin rights are provisioned by the operator; demo
              credentials live in the project README.
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}
