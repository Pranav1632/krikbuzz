'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, RefreshCw } from 'lucide-react';
import { ApiClientError, getMe, getMyPredictions, simulateBall, type AuthResponse } from '@/lib/api';
import type { AuthState, MyPrediction } from '@/lib/types';
import { useMatchStream, type StreamInitial } from '@/hooks/useMatchStream';
import { cn } from '@/lib/format';
import { Header } from './Header';
import { Scoreboard } from './Scoreboard';
import { PredictionPanel } from './PredictionPanel';
import { BallFeed } from './BallFeed';
import { Summaries } from './Summaries';
import { Leaderboard } from './Leaderboard';
import { ChatPanel } from './ChatPanel';
import { AskPanel } from './AskPanel';
import { AuthModal } from './AuthModal';

const STORAGE_KEY = 'krikbuzz.auth.v1';

type ToastTone = 'success' | 'error' | 'info';
interface Toast {
  id: number;
  tone: ToastTone;
  text: string;
}

function readStoredAuth(): AuthState | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthState> | null;
    const user = parsed?.user;
    if (
      parsed &&
      typeof parsed.token === 'string' &&
      user &&
      typeof user.id === 'string' &&
      typeof user.name === 'string' &&
      typeof user.email === 'string' &&
      (user.role === 'fan' || user.role === 'admin')
    ) {
      return { token: parsed.token, user: { id: user.id, name: user.name, email: user.email, role: user.role } };
    }
  } catch {
    // ignore malformed storage
  }
  return null;
}

function LiveMatchCentre({ initial }: { initial: StreamInitial }) {
  const matchId = initial.match.id;
  const {
    match,
    balls,
    chat,
    summaries,
    status,
    latencyMs,
    presence,
    lastResult,
    leaderboardVersion,
    predictionsVersion,
    summaryPing,
    pushLocalChat,
    dismissResult,
    refreshMatch,
  } = useMatchStream(initial, matchId);

  const [auth, setAuth] = useState<AuthState | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [myPredictions, setMyPredictions] = useState<MyPrediction[]>([]);
  const [mineVersion, setMineVersion] = useState(0);
  const [simulating, setSimulating] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const token = auth?.token ?? null;

  const showToast = useCallback((tone: ToastTone, text: string) => {
    setToast({ id: Date.now(), tone, text });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  const signOut = useCallback(() => {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    setAuth(null);
    setMyPredictions([]);
    showToast('info', 'Signed out — see you at the next ball.');
  }, [showToast]);

  // Restore session from localStorage, then verify the token in the background.
  useEffect(() => {
    let cancelled = false;
    const stored = readStoredAuth();
    if (!stored) return;
    setAuth(stored);
    getMe(stored.token)
      .then((user) => {
        if (!cancelled) {
          setAuth((prev) => (prev && prev.token === stored.token ? { token: stored.token, user } : prev));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 401) {
          try {
            window.localStorage.removeItem(STORAGE_KEY);
          } catch {
            // ignore
          }
          setAuth((prev) => (prev && prev.token === stored.token ? null : prev));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load my prediction history whenever auth, live scoring, or a manual refresh changes.
  useEffect(() => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    let cancelled = false;
    getMyPredictions(matchId, token)
      .then((list) => {
        if (!cancelled) setMyPredictions(list);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 401) signOut();
      });
    return () => {
      cancelled = true;
    };
  }, [matchId, token, predictionsVersion, mineVersion, signOut]);

  // Toast when a fresh innings summary lands over WS.
  const lastSummaryPingRef = useRef(summaryPing);
  useEffect(() => {
    if (summaryPing !== lastSummaryPingRef.current) {
      lastSummaryPingRef.current = summaryPing;
      showToast('info', 'New innings summary is ready — highlights are in.');
    }
  }, [summaryPing, showToast]);

  const openAuth = useCallback(() => setAuthOpen(true), []);
  const closeAuth = useCallback(() => setAuthOpen(false), []);

  const handleAuthenticated = useCallback(
    (res: AuthResponse) => {
      const next: AuthState = { token: res.token, user: res.user };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // storage may be unavailable (private mode) — session still works in memory
      }
      setAuth(next);
      setAuthOpen(false);
      setMineVersion((v) => v + 1);
      showToast('success', `Welcome, ${res.user.name.split(' ')[0]}! You're in.`);
    },
    [showToast],
  );

  const handlePredictionCreated = useCallback((prediction: MyPrediction) => {
    setMyPredictions((prev) => [prediction, ...prev.filter((item) => item.id !== prediction.id)]);
  }, []);

  const handleRefreshMine = useCallback(() => setMineVersion((v) => v + 1), []);

  const handleLockedRefresh = useCallback(() => {
    void refreshMatch();
    setMineVersion((v) => v + 1);
  }, [refreshMatch]);

  const handleAdminSimulate = useCallback(async () => {
    if (!auth || auth.user.role !== 'admin' || simulating) return;
    setSimulating(true);
    try {
      await simulateBall(matchId, auth.token);
      showToast('success', 'Ball bowled — watch it land in the feed.');
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        signOut();
        showToast('error', 'Admin session expired — sign in again.');
      } else {
        showToast('error', err instanceof Error ? err.message : 'Could not simulate a ball.');
      }
    } finally {
      setSimulating(false);
    }
  }, [auth, matchId, simulating, showToast, signOut]);

  return (
    <div className="relative min-h-dvh overflow-x-hidden">
      {/* Stadium-at-night backdrop */}
      <div aria-hidden className="pointer-events-none fixed inset-0 -z-10">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(16,185,129,0.16),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(56,189,248,0.10),_transparent_50%)]" />
        <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(5,7,13,0.1)_0%,#05070d_88%)]" />
      </div>

      <Header
        status={status}
        latencyMs={latencyMs}
        presence={presence}
        auth={auth}
        simulating={simulating}
        onOpenAuth={openAuth}
        onSignOut={signOut}
        onAdminSimulate={() => void handleAdminSimulate()}
      />

      <main className="mx-auto w-full max-w-6xl px-3 pb-16 pt-4 sm:px-6 sm:pt-6">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start lg:gap-5">
          <div className="lg:col-span-12">
            <Scoreboard match={match} balls={balls} />
          </div>

          {/* Left column on desktop; on mobile children participate in the single-column order */}
          <div className="contents lg:col-span-7 lg:flex lg:flex-col lg:gap-5">
            <div className="order-2">
              <BallFeed balls={balls} match={match} />
            </div>
            <div className="order-6">
              <Summaries summaries={summaries} ping={summaryPing} />
            </div>
          </div>

          {/* Right column on desktop */}
          <div className="contents lg:col-span-5 lg:flex lg:flex-col lg:gap-5">
            <div className="order-1">
              <PredictionPanel
                match={match}
                auth={auth}
                myPredictions={myPredictions}
                lastResult={lastResult}
                onNeedAuth={openAuth}
                onPredictionCreated={handlePredictionCreated}
                onLockedRefresh={handleLockedRefresh}
                onRefreshMine={handleRefreshMine}
                onResultDismiss={dismissResult}
              />
            </div>
            <div className="order-3">
              <Leaderboard matchId={matchId} auth={auth} version={leaderboardVersion} onNeedAuth={openAuth} />
            </div>
            <div className="order-4">
              <ChatPanel
                matchId={matchId}
                messages={chat}
                auth={auth}
                onNeedAuth={openAuth}
                onLocalMessage={pushLocalChat}
              />
            </div>
            <div className="order-5">
              <AskPanel matchId={matchId} />
            </div>
          </div>
        </div>

        <footer className="mt-8 flex flex-col items-center gap-1.5 text-center text-[11px] leading-relaxed text-slate-600">
          <p>
            Krikbuzz Live · demo simulator bowls continuously · scores, predictions, chat &amp;
            commentary stream over a raw WebSocket.
          </p>
          <p>Prediction points: exact bucket = 10 · adjacent bucket = 3 · one pick per fan per over.</p>
        </footer>
      </main>

      <AuthModal open={authOpen} onClose={closeAuth} onAuthenticated={handleAuthenticated} />

      {/* Toasts */}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4"
      >
        {toast && (
          <div
            key={toast.id}
            role="status"
            className={cn(
              'kb-toast-in flex max-w-md items-center gap-2 rounded-full px-4 py-2.5 text-xs font-semibold shadow-2xl ring-1 backdrop-blur',
              toast.tone === 'success' && 'bg-emerald-400/15 text-emerald-100 ring-emerald-300/30',
              toast.tone === 'error' && 'bg-rose-500/15 text-rose-100 ring-rose-400/30',
              toast.tone === 'info' && 'bg-slate-800/90 text-slate-100 ring-white/15',
            )}
          >
            {toast.tone === 'success' && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden />}
            {toast.tone === 'error' && <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" aria-hidden />}
            {toast.tone === 'info' && <Info className="h-4 w-4 shrink-0 text-sky-300" aria-hidden />}
            <span>{toast.text}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function BootError({ loadError }: { loadError?: string | null }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <div className="w-full max-w-md rounded-3xl border border-white/10 bg-white/[0.03] p-6 text-center shadow-2xl">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-emerald-300 via-teal-400 to-sky-500 text-xl font-black text-slate-950">
          K
        </div>
        <h1 className="mt-4 text-lg font-bold tracking-tight text-white">Match centre is warming up</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
          {loadError ??
            'The live match data could not be loaded right now. The server or its database may still be starting up — retry in a moment.'}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-300 to-teal-300 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110"
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          Retry
        </button>
        <p className="mt-3 text-[11px] text-slate-600">
          Krikbuzz Live — real-time cricket match centre.
        </p>
      </div>
    </div>
  );
}

export function MatchCentre({
  initial,
  loadError,
}: {
  initial: StreamInitial | null;
  loadError?: string | null;
}) {
  if (!initial) return <BootError loadError={loadError} />;
  return <LiveMatchCentre initial={initial} />;
}
