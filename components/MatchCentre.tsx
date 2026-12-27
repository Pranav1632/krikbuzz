'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  FileText,
  Info,
  MessageCircle,
  RefreshCw,
  Target,
  Trophy,
} from 'lucide-react';
import { ApiClientError, getMe, getMyPredictions, simulateBall, type AuthResponse } from '@/lib/api';
import type { AuthState, MyPrediction } from '@/lib/types';
import { useMatchStream, type StreamInitial } from '@/hooks/useMatchStream';
import { cn } from '@/lib/format';
import { loadLastMatchSnapshot } from '@/lib/offline';
import { OfflineBanner } from './OfflineBanner';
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
    restoredFromSnapshot,
    pushLocalChat,
    dismissResult,
    refreshMatch,
  } = useMatchStream(initial, matchId);
  const offline = status === 'offline';

  const [auth, setAuth] = useState<AuthState | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'feed' | 'ask' | 'predict' | 'leaderboard' | 'chat' | 'summaries'>('feed');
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
    <div className="min-h-dvh bg-paper">
      <Header
        status={status}
        latencyMs={latencyMs}
        presence={presence}
        auth={auth}
        simulating={simulating}
        onOpenAuth={openAuth}
        onSignOut={signOut}
        onAdminSimulate={() => void handleAdminSimulate()}
        onToast={showToast}
      />

      <main className="mx-auto w-full max-w-6xl px-3 pb-16 pt-4 sm:px-6 sm:pt-5">
        {offline && (
          <OfflineBanner matchId={matchId} lastSeq={match.lastSeq} restored={restoredFromSnapshot} />
        )}
        <div className="space-y-4">
          <Scoreboard match={match} balls={balls} />

          {/* Clean tab bar for demo Match Centre features */}
          <nav
            aria-label="Match centre sections"
            className="kb-surface overflow-hidden"
          >
            <div
              className="kb-scroll flex items-center gap-1 overflow-x-auto border-b border-line px-2 sm:px-3"
              role="tablist"
              aria-label="Demo match panels"
            >
              {(
                [
                  { key: 'feed', label: 'Ball Feed', icon: BarChart3, count: balls.filter((b) => b.cycle === match.cycle).length, dot: false },
                  { key: 'ask', label: 'Ask the Match', icon: Bot, count: null, dot: false },
                  { key: 'predict', label: 'Predict', icon: Target, count: null, dot: match.prediction.open },
                  { key: 'leaderboard', label: 'Leaderboard', icon: Trophy, count: null, dot: false },
                  { key: 'chat', label: 'Fan Chat', icon: MessageCircle, count: chat.length, dot: false },
                  { key: 'summaries', label: 'Summaries', icon: FileText, count: summaries.length, dot: false },
                ] as const
              ).map(({ key, label, icon: Icon, count, dot }) => {
                const selected = activeTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveTab(key)}
                    className={cn(
                      '-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3.5 py-3 text-[14px] font-semibold transition-colors',
                      selected
                        ? 'border-brand text-brand'
                        : 'border-transparent text-slate-600 hover:text-ink',
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden />
                    <span>{label}</span>
                    {dot && (
                      <span
                        className="kb-pulse h-2 w-2 rounded-full bg-turf"
                        title="Prediction window open"
                        aria-label="open"
                      />
                    )}
                    {count !== null && count > 0 && (
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums',
                          selected ? 'bg-brand-soft text-brand' : 'bg-paper text-slate-600',
                        )}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Active tab panel */}
          <div className="min-w-0">
            {activeTab === 'feed' && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
                <div className="lg:col-span-8">
                  <BallFeed balls={balls} match={match} />
                </div>
                <div className="space-y-5 lg:col-span-4">
                  <PredictionPanel
                    match={match}
                    auth={auth}
                    myPredictions={myPredictions}
                    lastResult={lastResult}
                    offline={offline}
                    onNeedAuth={openAuth}
                    onPredictionCreated={handlePredictionCreated}
                    onLockedRefresh={handleLockedRefresh}
                    onRefreshMine={handleRefreshMine}
                    onResultDismiss={dismissResult}
                  />
                </div>
              </div>
            )}
            {activeTab === 'ask' && <AskPanel matchId={matchId} offline={offline} />}
            {activeTab === 'predict' && (
              <PredictionPanel
                match={match}
                auth={auth}
                myPredictions={myPredictions}
                lastResult={lastResult}
                offline={offline}
                onNeedAuth={openAuth}
                onPredictionCreated={handlePredictionCreated}
                onLockedRefresh={handleLockedRefresh}
                onRefreshMine={handleRefreshMine}
                onResultDismiss={dismissResult}
              />
            )}
            {activeTab === 'leaderboard' && (
              <Leaderboard matchId={matchId} auth={auth} version={leaderboardVersion} onNeedAuth={openAuth} />
            )}
            {activeTab === 'chat' && (
              <ChatPanel
                matchId={matchId}
                messages={chat}
                auth={auth}
                offline={offline}
                onNeedAuth={openAuth}
                onLocalMessage={pushLocalChat}
              />
            )}
            {activeTab === 'summaries' && <Summaries summaries={summaries} ping={summaryPing} />}
          </div>
        </div>

        <footer className="mt-8 flex flex-col items-center gap-1.5 border-t border-line pt-5 text-center text-[11px] leading-relaxed text-slate-500">
          <p>
            Krikbuzz Match Centre (demo) · scores, predictions, chat &amp; commentary stream live over a raw
            WebSocket with reconnect replay and grounded AI tools.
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
              'kb-toast-in flex max-w-md items-center gap-2 rounded-md border px-4 py-2.5 text-xs font-semibold shadow-lg',
              toast.tone === 'success' && 'border-emerald-200 bg-emerald-50 text-emerald-800',
              toast.tone === 'error' && 'border-red-200 bg-red-50 text-red-700',
              toast.tone === 'info' && 'border-slate-200 bg-white text-slate-700',
            )}
          >
            {toast.tone === 'success' && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden />}
            {toast.tone === 'error' && <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" aria-hidden />}
            {toast.tone === 'info' && <Info className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />}
            <span>{toast.text}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function BootError({ loadError }: { loadError?: string | null }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-paper px-4">
      <div className="w-full max-w-md rounded-lg border border-line bg-white p-6 text-center shadow-sm">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-md bg-brand text-xl font-black text-white">
          K
        </div>
        <h1 className="mt-4 text-lg font-bold tracking-tight text-ink">Match centre is warming up</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
          {loadError ??
            'The live match data could not be loaded right now. The server or its database may still be starting up — retry in a moment.'}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 inline-flex items-center gap-2 rounded-md bg-brand px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-dark"
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          Retry
        </button>
        <p className="mt-3 text-[11px] text-slate-400">Krikbuzz — live cricket scores &amp; match centre.</p>
      </div>
    </div>
  );
}

function OfflineSnapshotBoot({ loadError }: { loadError?: string | null }) {
  const [snapshot, setSnapshot] = useState<StreamInitial | null | undefined>(undefined);

  useEffect(() => {
    const saved = loadLastMatchSnapshot();
    setSnapshot(
      saved ? { match: saved.match, balls: saved.balls, chat: saved.chat, summaries: saved.summaries } : null,
    );
  }, []);

  if (snapshot === undefined) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-paper px-4 text-sm text-slate-500">
        Loading your saved scorecard…
      </div>
    );
  }
  if (snapshot) return <LiveMatchCentre initial={snapshot} />;
  return <BootError loadError={loadError} />;
}

export function MatchCentre({
  initial,
  loadError,
}: {
  initial: StreamInitial | null;
  loadError?: string | null;
}) {
  if (!initial) return <OfflineSnapshotBoot loadError={loadError} />;
  return <LiveMatchCentre initial={initial} />;
}
