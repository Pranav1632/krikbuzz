'use client';

// Operator/demo control panel UI (/admin).
// Separate from the Round 2 fan/admin JWT auth contract — exists to toggle AI mode, cadence,
// and simulator controls live without redeploying (e.g. preserving API quota).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowLeft,
  Cpu,
  Globe2,
  Heart,
  LogOut,
  MousePointerClick,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';

interface ControlsSnapshot {
  llmMode: 'plan2api' | 'mock';
  llmModeOverridden: boolean;
  envLlmMode: 'plan2api' | 'mock';
  hasPlan2ApiKey: boolean;
  plan2ApiModel: string;
  hasRapidRouterKey: boolean;
  rapidRouterModel: string;
  simTargetMs: number;
  simTargetMsOverridden: boolean;
  envSimTargetMs: number;
  simulatorPaused: boolean;
}

interface AdminStatusResponse {
  authenticated: boolean;
  username?: string;
  controls?: ControlsSnapshot;
  keepAlive?: { enabled: boolean; url: string | null; intervalMs: number };
  system?: {
    uptimeSec: number;
    memoryMb: { rss: number; heapUsed: number };
    db: { totalCount: number; idleCount: number; waitingCount: number };
    redis: { enabled: boolean; status: string };
    ws: { connections: number; rooms: Array<{ matchId: string; clients: number }> };
    live: {
      pollerRunning: boolean;
      list: { breaker: { state: string }; lastError: string | null };
    };
    news: {
      pollerRunning: boolean;
      counts: { total: number; pending: number; aiCount: number; fallbackCount: number };
      lastError: string | null;
    };
  };
}

interface AdminAnalyticsSnapshot {
  users: {
    total: number;
    fans: number;
    admins: number;
    signups24h: number;
    logins24h: number;
    logins7d: number;
    recentUsers: Array<{
      id: string;
      name: string;
      emailMasked: string;
      role: string;
      createdAt: string;
      loginCount: number;
      lastLoginAt: string | null;
    }>;
  };
  activity: {
    activeVisitors24h: number;
    events24h: number;
    totalClicks: number;
    totalLoves: number;
    aiCommentaryActivations: number;
  };
  topClickedMatches: Array<{ matchId: string; label: string; clicks: number; loves: number }>;
  topLovedMatches: Array<{ matchId: string; label: string; loves: number }>;
  countries: Array<{ code: string; name: string; flag: string; events: number; uniqueVisitors: number; pct: number }>;
  recentEvents: Array<{
    id: number;
    eventType: string;
    actor: string;
    country: string;
    countryFlag: string;
    matchId: string | null;
    matchLabel: string | null;
    path: string | null;
    createdAt: string;
  }>;
}

const CADENCE_PRESETS = [
  { label: '2s (Contract)', ms: 2000 },
  { label: '5s', ms: 5000 },
  { label: '15s', ms: 15000 },
  { label: '45s', ms: 45000 },
  { label: '60s (1/min)', ms: 60000 },
];

export function AdminConsole() {
  const [status, setStatus] = useState<AdminStatusResponse | null>(null);
  const [analytics, setAnalytics] = useState<AdminAnalyticsSnapshot | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [customMs, setCustomMs] = useState('2000');

  const notify = (tone: 'ok' | 'err', text: string) => {
    setToast({ tone, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  };

  const loadAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    try {
      const res = await fetch('/api/admin/analytics', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; analytics: AdminAnalyticsSnapshot };
        if (data.ok && data.analytics) setAnalytics(data.analytics);
      }
    } catch {
      // leave previous snapshot visible
    } finally {
      setAnalyticsLoading(false);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/status', { cache: 'no-store' });
      const data = (await res.json()) as AdminStatusResponse;
      if (res.status === 401) {
        setStatus({ authenticated: false });
        setAnalytics(null);
      } else if (res.ok) {
        setStatus(data);
        if (data.controls) setCustomMs(String(data.controls.simTargetMs));
        void loadAnalytics();
      } else {
        setStatus({ authenticated: false });
      }
    } catch {
      notify('err', 'Could not reach /api/admin/status.');
    } finally {
      setLoading(false);
    }
  }, [loadAnalytics]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setBusy('login');
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string };
      if (!res.ok) {
        notify('err', data.message || 'Sign in failed.');
        return;
      }
      setPassword('');
      await loadStatus();
      notify('ok', 'Signed in to operator controls.');
    } finally {
      setBusy(null);
    }
  }

  async function handleLogout() {
    setBusy('logout');
    try {
      await fetch('/api/admin/logout', { method: 'POST' });
      setStatus({ authenticated: false });
    } finally {
      setBusy(null);
    }
  }

  async function updateControls(
    label: string,
    payload: { llmMode?: 'mock' | 'plan2api' | null; simTargetMs?: number | null; simulatorPaused?: boolean },
  ) {
    setBusy(label);
    try {
      const res = await fetch('/api/admin/controls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { controls?: ControlsSnapshot; message?: string };
      if (!res.ok) {
        notify('err', data.message || 'Update failed.');
        return;
      }
      await loadStatus();
      notify('ok', 'Control updated immediately.');
    } finally {
      setBusy(null);
    }
  }

  async function runAction(action: 'simulate_1' | 'simulate_6' | 'requeue_news' | 'refresh_news') {
    setBusy(action);
    try {
      const res = await fetch('/api/admin/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as {
        message?: string;
        lastSeq?: number | null;
        score?: { runs: number; wickets: number; overs: string } | null;
        requeued?: number;
        analyzed?: number;
        refreshed?: { inserted: number; seen: number } | null;
      };
      if (!res.ok) {
        notify('err', data.message || 'Action failed.');
        return;
      }
      if (action === 'simulate_1' || action === 'simulate_6') {
        notify(
          'ok',
          `Simulated ${action === 'simulate_6' ? '6 balls' : '1 ball'} -> seq #${data.lastSeq} (${data.score?.runs}/${data.score?.wickets} in ${data.score?.overs} ov).`,
        );
      } else if (action === 'requeue_news') {
        notify('ok', `Re-queued ${data.requeued ?? 0} fallback articles (${data.analyzed ?? 0} processed).`);
      } else {
        notify(
          'ok',
          data.refreshed
            ? `News refreshed: ${data.refreshed.inserted} new / ${data.refreshed.seen} seen.`
            : 'News refresh completed.',
        );
      }
      await loadStatus();
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12 text-center text-sm text-slate-500">
        Loading operator panel…
      </div>
    );
  }

  if (!status?.authenticated) {
    return (
      <div className="mx-auto max-w-md px-4 py-12">
        <Link href="/" className="mb-6 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-brand">
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Krikbuzz
        </Link>
        <div className="rounded-lg border border-line bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-brand" />
            <h1 className="text-lg font-bold text-ink">Operator Controls</h1>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Demo control panel for toggling AI mode, ball cadence, and manual actions without redeploying.
            Separate from the Round 2 fan/admin JWT API contract.
          </p>

          {toast && (
            <div
              role="alert"
              className={`mt-4 rounded-md border px-3 py-2 text-xs ${
                toast.tone === 'err'
                  ? 'border-red-200 bg-red-50 text-red-700'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700'
              }`}
            >
              {toast.text}
            </div>
          )}

          <form onSubmit={handleLogin} className="mt-5 space-y-4">
            <div>
              <label htmlFor="admin-username" className="block text-xs font-semibold text-slate-700">
                Username
              </label>
              <input
                id="admin-username"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="pranav1632"
                className="mt-1 h-10 w-full rounded-md border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand"
              />
            </div>
            <div>
              <label htmlFor="admin-password" className="block text-xs font-semibold text-slate-700">
                Password
              </label>
              <input
                id="admin-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Raptor22"
                className="mt-1 h-10 w-full rounded-md border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand"
              />
            </div>
            <button
              type="submit"
              disabled={busy === 'login'}
              className="h-10 w-full rounded-md bg-brand text-sm font-semibold text-white hover:bg-brand-dark disabled:opacity-60"
            >
              {busy === 'login' ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const c = status.controls!;
  const s = status.system!;
  const ka = status.keepAlive;

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-brand" />
            <h1 className="text-xl font-bold text-ink">Krikbuzz Operator Controls</h1>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Signed in as <span className="font-semibold text-ink">{status.username}</span> · Runtime overrides
            apply immediately and reset to env defaults on redeploy.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/match/demo"
            className="rounded-md border border-line bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-300"
          >
            Open Demo Match
          </Link>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="inline-flex items-center gap-1 rounded-md border border-line bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-300"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={busy === 'logout'}
            className="inline-flex items-center gap-1 rounded-md border border-line bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:text-brand"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </div>

      {toast && (
        <div
          role="status"
          className={`mt-4 rounded-md border px-3 py-2 text-xs font-medium ${
            toast.tone === 'err'
              ? 'border-red-200 bg-red-50 text-red-700'
              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
          }`}
        >
          {toast.text}
        </div>
      )}

      <div className="mt-6 grid gap-5 md:grid-cols-2">
        {/* AI Mode Card */}
        <section className="rounded-lg border border-line bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
              <Sparkles className="h-4 w-4 text-brand" />
              Ball Commentary AI Mode
            </h2>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                c.llmMode === 'plan2api'
                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border border-slate-200 bg-slate-100 text-slate-600'
              }`}
            >
              {c.llmMode === 'plan2api' ? 'Ball AI Live' : 'Ball AI Paused'}
            </span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">
            Controls <span className="font-semibold text-ink">per-ball commentary only</span> to save quota.
            Innings summaries, news desk, Ask routing &amp; moderation always use{' '}
            <code className="font-mono text-slate-700">{c.plan2ApiModel}</code> when a key is set
            {c.hasRapidRouterKey ? (
              <>
                {' '}
                (fallback:{' '}
                <code className="font-mono text-slate-700">{c.rapidRouterModel}</code>)
              </>
            ) : null}
            . Key present:{' '}
            <span
              className={
                c.hasPlan2ApiKey || c.hasRapidRouterKey
                  ? 'font-semibold text-emerald-700'
                  : 'font-semibold text-red-600'
              }
            >
              {c.hasPlan2ApiKey && c.hasRapidRouterKey
                ? 'Primary + Fallback'
                : c.hasPlan2ApiKey
                  ? 'Primary'
                  : c.hasRapidRouterKey
                    ? 'Fallback only'
                    : 'No'}
            </span>
            {c.llmModeOverridden ? ` (overriding env: ${c.envLlmMode})` : ' (using env default)'}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void updateControls('llm-mock', { llmMode: 'mock' })}
              className={`rounded-md border px-3.5 py-2 text-xs font-semibold ${
                c.llmMode === 'mock'
                  ? 'border-ink bg-ink text-white'
                  : 'border-line bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              Pause AI (mock)
            </button>
            <button
              type="button"
              disabled={busy !== null || !(c.hasPlan2ApiKey || c.hasRapidRouterKey)}
              onClick={() => void updateControls('llm-live', { llmMode: 'plan2api' })}
              className={`rounded-md border px-3.5 py-2 text-xs font-semibold disabled:opacity-50 ${
                c.llmMode === 'plan2api'
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-line bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              Enable Live AI (plan2api)
            </button>
            {c.llmModeOverridden && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void updateControls('llm-reset', { llmMode: null })}
                className="rounded-md border border-line px-3 py-2 text-xs font-medium text-slate-500 hover:text-ink"
              >
                Reset to env
              </button>
            )}
          </div>
        </section>

        {/* Ball Cadence Card */}
        <section className="rounded-lg border border-line bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
              <Zap className="h-4 w-4 text-brand" />
              Demo Ball Cadence
            </h2>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-bold tabular-nums text-ink">
              {c.simulatorPaused ? 'PAUSED' : `${(c.simTargetMs / 1000).toFixed(1)}s / ball`}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Env default: <span className="font-mono">{c.envSimTargetMs} ms</span>. Round 2 brief expects{' '}
            <span className="font-semibold text-ink">&lt;= 3 s</span> (`2000 ms`) during automated tests.
          </p>

          <div className="mt-3 flex flex-wrap gap-1.5">
            {CADENCE_PRESETS.map((preset) => (
              <button
                key={preset.ms}
                type="button"
                disabled={busy !== null}
                onClick={() => void updateControls(`cadence-${preset.ms}`, { simTargetMs: preset.ms })}
                className={`rounded-md border px-2.5 py-1.5 text-[11.5px] font-semibold ${
                  c.simTargetMs === preset.ms
                    ? 'border-brand bg-brand text-white'
                    : 'border-line bg-white text-slate-700 hover:border-slate-300'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="number"
              min={500}
              max={60000}
              step={500}
              value={customMs}
              onChange={(e) => setCustomMs(e.target.value)}
              className="h-9 w-28 rounded-md border border-line bg-white px-2.5 font-mono text-xs text-ink outline-none focus:border-brand"
              aria-label="Custom cadence in milliseconds"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                const parsed = Number(customMs);
                if (!Number.isFinite(parsed) || parsed < 500 || parsed > 60000) {
                  notify('err', 'Enter a value between 500 and 60000 ms.');
                  return;
                }
                void updateControls('cadence-custom', { simTargetMs: Math.round(parsed) });
              }}
              className="h-9 rounded-md border border-line bg-white px-3 text-xs font-semibold text-ink hover:border-slate-300"
            >
              Set ms
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void updateControls('pause-toggle', { simulatorPaused: !c.simulatorPaused })
              }
              className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-semibold ${
                c.simulatorPaused
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-amber-300 bg-amber-50 text-amber-800'
              }`}
            >
              {c.simulatorPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              {c.simulatorPaused ? 'Resume' : 'Pause'}
            </button>
          </div>
        </section>
      </div>

      {/* Quick Actions */}
      <section className="mt-5 rounded-lg border border-line bg-white p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
          <Activity className="h-4 w-4 text-brand" />
          Manual Actions
        </h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runAction('simulate_1')}
            className="rounded-md bg-brand px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-dark disabled:opacity-50"
          >
            Simulate 1 ball
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runAction('simulate_6')}
            className="rounded-md border border-brand bg-brand-soft px-3.5 py-2 text-xs font-semibold text-brand hover:bg-red-100 disabled:opacity-50"
          >
            Simulate 1 over (6 balls)
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runAction('refresh_news')}
            className="rounded-md border border-line bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-slate-300 disabled:opacity-50"
          >
            Refresh news desk
          </button>
          <button
            type="button"
            disabled={busy !== null || !(c.hasPlan2ApiKey || c.hasRapidRouterKey)}
            onClick={() => void runAction('requeue_news')}
            className="rounded-md border border-line bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-slate-300 disabled:opacity-50"
          >
            Re-queue fallback news for AI
          </button>
        </div>
      </section>

      {/* Diagnostics */}
      <section className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-line bg-white p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Memory / Uptime</p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-ink">{s.memoryMb.rss} MB</p>
          <p className="text-[11px] text-slate-500">Heap {s.memoryMb.heapUsed} MB · up {s.uptimeSec}s</p>
        </div>
        <div className="rounded-lg border border-line bg-white p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Database & Redis</p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-ink">
            {s.db.totalCount} conn
          </p>
          <p className="text-[11px] text-slate-500">
            idle {s.db.idleCount} · wait {s.db.waitingCount} · Redis {s.redis.status}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-white p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">WebSockets</p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-ink">{s.ws.connections}</p>
          <p className="text-[11px] text-slate-500">
            Keep-alive: {ka?.enabled ? `${Math.round(ka.intervalMs / 1000)}s` : 'off'}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-white p-4">
          <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            <Cpu className="h-3 w-3" /> News Desk
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-ink">
            {s.news.counts.aiCount} / {s.news.counts.total} AI
          </p>
          <p className="text-[11px] text-slate-500">
            fallback {s.news.counts.fallbackCount} · pending {s.news.counts.pending}
          </p>
        </div>
      </section>

      {/* User & Match Monitoring Dashboard */}
      <section className="mt-6 space-y-5 border-t border-line pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-ink">
              <Users className="h-4 w-4 text-brand" aria-hidden />
              User Activity, Countries &amp; Match Popularity
            </h2>
            <p className="text-xs text-slate-500">
              Live telemetry from Postgres (`user_events` + `match_loves` + `users`). Cookie consent honored for anonymous visitor tracking.
            </p>
          </div>
          <button
            type="button"
            disabled={analyticsLoading}
            onClick={() => void loadAnalytics()}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-300 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${analyticsLoading ? 'animate-spin' : ''}`} aria-hidden />
            Refresh Analytics
          </button>
        </div>

        {!analytics ? (
          <div className="rounded-lg border border-line bg-white p-6 text-center text-xs text-slate-500">
            Loading user &amp; match telemetry…
          </div>
        ) : (
          <>
            {/* KPI Row */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-lg border border-line bg-white p-3.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Users</p>
                <p className="mt-1 font-mono text-xl font-bold tabular-nums text-ink">{analytics.users.total}</p>
                <p className="text-[11px] text-slate-500">
                  {analytics.users.fans} fans · {analytics.users.admins} admin · +{analytics.users.signups24h} 24h
                </p>
              </div>
              <div className="rounded-lg border border-line bg-white p-3.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Logins</p>
                <p className="mt-1 font-mono text-xl font-bold tabular-nums text-ink">{analytics.users.logins24h}</p>
                <p className="text-[11px] text-slate-500">last 24h · {analytics.users.logins7d} in 7d</p>
              </div>
              <div className="rounded-lg border border-line bg-white p-3.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Active Visitors</p>
                <p className="mt-1 font-mono text-xl font-bold tabular-nums text-ink">
                  {analytics.activity.activeVisitors24h}
                </p>
                <p className="text-[11px] text-slate-500">{analytics.activity.events24h} events (24h)</p>
              </div>
              <div className="rounded-lg border border-line bg-white p-3.5">
                <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <MousePointerClick className="h-3 w-3" /> Clicks / Loves
                </p>
                <p className="mt-1 font-mono text-xl font-bold tabular-nums text-ink">
                  {analytics.activity.totalClicks} / {analytics.activity.totalLoves}
                </p>
                <p className="text-[11px] text-slate-500">match clicks · hearts</p>
              </div>
              <div className="rounded-lg border border-line bg-white p-3.5">
                <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <Sparkles className="h-3 w-3" /> AI Comm Opt-ins
                </p>
                <p className="mt-1 font-mono text-xl font-bold tabular-nums text-ink">
                  {analytics.activity.aiCommentaryActivations}
                </p>
                <p className="text-[11px] text-slate-500">signed-in activations</p>
              </div>
            </div>

            {/* Most Clicked + Most Loved + Countries */}
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="rounded-lg border border-line bg-white p-4 shadow-sm">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink">
                  <MousePointerClick className="h-4 w-4 text-brand" />
                  Most Clicked Matches
                </h3>
                {analytics.topClickedMatches.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-400">No match clicks recorded yet.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {analytics.topClickedMatches.map((m) => (
                      <li key={m.matchId} className="flex items-center justify-between gap-2 text-xs">
                        <Link href={`/match/${m.matchId}`} className="truncate font-semibold text-ink hover:text-brand">
                          {m.label}
                        </Link>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-600">
                          {m.clicks} clicks · {m.loves} ♥
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-lg border border-line bg-white p-4 shadow-sm">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink">
                  <Heart className="h-4 w-4 text-brand" />
                  Most Loved Matches
                </h3>
                {analytics.topLovedMatches.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-400">No loved matches yet.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {analytics.topLovedMatches.map((m) => (
                      <li key={m.matchId} className="flex items-center justify-between gap-2 text-xs">
                        <Link href={`/match/${m.matchId}`} className="truncate font-semibold text-ink hover:text-brand">
                          {m.label}
                        </Link>
                        <span className="shrink-0 rounded-full border border-red-200 bg-red-50 px-2 py-0.5 font-mono text-[10.5px] font-bold tabular-nums text-brand">
                          ♥ {m.loves}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-lg border border-line bg-white p-4 shadow-sm">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink">
                  <Globe2 className="h-4 w-4 text-brand" />
                  Audience by Country
                </h3>
                {analytics.countries.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-400">No country data yet.</p>
                ) : (
                  <ul className="mt-3 space-y-2.5">
                    {analytics.countries.map((co) => (
                      <li key={co.code}>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-ink">
                            {co.flag} {co.name}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-slate-600">
                            {co.uniqueVisitors} users · {co.pct}%
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                          <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(4, co.pct)}%` }} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Users & Recent Activity */}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="overflow-hidden rounded-lg border border-line bg-white shadow-sm">
                <div className="border-b border-line bg-slate-50 px-4 py-2.5">
                  <h3 className="text-sm font-bold text-ink">Registered Users &amp; Logins</h3>
                </div>
                <div className="kb-scroll overflow-x-auto">
                  <table className="w-full min-w-[420px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-line text-[10px] uppercase tracking-wider text-slate-400">
                        <th className="px-4 py-2 font-bold">User</th>
                        <th className="px-2 py-2 font-bold">Role</th>
                        <th className="px-2 py-2 text-right font-bold">Logins</th>
                        <th className="px-4 py-2 text-right font-bold">Last Login</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {analytics.users.recentUsers.map((u) => (
                        <tr key={u.id}>
                          <td className="px-4 py-2">
                            <p className="font-semibold text-ink">{u.name}</p>
                            <p className="font-mono text-[10.5px] text-slate-400">{u.emailMasked}</p>
                          </td>
                          <td className="px-2 py-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                u.role === 'admin'
                                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {u.role}
                            </span>
                          </td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-700">
                            {u.loginCount}
                          </td>
                          <td className="px-4 py-2 text-right font-mono text-[10.5px] text-slate-500">
                            {u.lastLoginAt
                              ? new Date(u.lastLoginAt).toLocaleString('en-IN', {
                                  month: 'short',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : 'Never'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="overflow-hidden rounded-lg border border-line bg-white shadow-sm">
                <div className="border-b border-line bg-slate-50 px-4 py-2.5">
                  <h3 className="text-sm font-bold text-ink">Recent User Activity</h3>
                </div>
                <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto px-4 py-1 text-xs">
                  {analytics.recentEvents.length === 0 ? (
                    <li className="py-6 text-center text-slate-400">No activity events yet.</li>
                  ) : (
                    analytics.recentEvents.map((ev) => (
                      <li key={ev.id} className="flex items-center justify-between gap-2 py-2">
                        <div className="min-w-0">
                          <span className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                            {ev.eventType}
                          </span>
                          <span className="font-semibold text-ink">{ev.actor}</span>
                          {ev.matchLabel && (
                            <span className="ml-1 text-slate-500">· {ev.matchLabel}</span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400">
                          {ev.countryFlag}{' '}
                          {new Date(ev.createdAt).toLocaleTimeString('en-IN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
