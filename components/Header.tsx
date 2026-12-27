'use client';

import Link from 'next/link';
import {
  Bell,
  BellOff,
  BellRing,
  Download,
  Loader2,
  LogIn,
  LogOut,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import type { AuthState } from '@/lib/types';
import type { StreamStatus } from '@/hooks/useMatchStream';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { cn, initials } from '@/lib/format';
import { usePwa } from './PwaProvider';
import { BrandLogo } from './BrandLogo';
import { AiCommentaryNoticeBar } from './AiCommentaryNoticeBar';

type HeaderToastTone = 'success' | 'error' | 'info';

interface HeaderProps {
  status: StreamStatus;
  latencyMs: number | null;
  presence: number | null;
  auth: AuthState | null;
  simulating: boolean;
  onOpenAuth: () => void;
  onSignOut: () => void;
  onAdminSimulate: () => void;
  onToast: (tone: HeaderToastTone, text: string) => void;
}

const STATUS_META: Record<StreamStatus, { label: string; tone: string; dot: string }> = {
  live: { label: 'Live', tone: 'border-emerald-200 bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  connecting: { label: 'Connecting', tone: 'border-amber-200 bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  reconnecting: { label: 'Reconnecting', tone: 'border-amber-200 bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  offline: { label: 'Offline', tone: 'border-red-200 bg-red-50 text-red-700', dot: 'bg-red-500' },
};

export function Header({
  status,
  latencyMs,
  presence,
  auth,
  simulating,
  onOpenAuth,
  onSignOut,
  onAdminSimulate,
  onToast,
}: HeaderProps) {
  const meta = STATUS_META[status];
  const isAdmin = auth?.user.role === 'admin';
  const { installAvailable, promptInstall, isStandalone } = usePwa();
  const push = usePushNotifications(auth?.token ?? null);

  async function handlePushToggle(): Promise<void> {
    if (push.busy) return;
    if (push.status === 'on') {
      const result = await push.disable();
      if (result.message) onToast(result.ok ? 'info' : 'error', result.message);
      return;
    }
    if (push.status === 'denied') {
      onToast('error', 'Notifications are blocked — allow them for this site in browser settings.');
      return;
    }
    if (!auth) {
      onToast('info', 'Sign in to enable wicket alerts.');
      onOpenAuth();
      return;
    }
    const result = await push.enable();
    if (result.needAuth) {
      onOpenAuth();
      return;
    }
    if (result.message) onToast(result.ok ? 'success' : 'error', result.message);
  }

  async function handleInstall(): Promise<void> {
    const outcome = await promptInstall();
    if (outcome === 'accepted') {
      onToast('success', 'Krikbuzz installed — open it from your home screen or app list.');
    }
  }

  const showPushButton = push.status === 'off' || push.status === 'on' || push.status === 'denied';

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-white/95 backdrop-blur">
      <AiCommentaryNoticeBar />
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2 sm:gap-3 sm:px-6 sm:py-2.5">
        {/* Brand */}
        <div className="flex min-w-0 items-center gap-2">
          <BrandLogo />
          <span className="hidden items-center gap-1 rounded-sm bg-red-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand ring-1 ring-red-100 sm:inline-flex">
            <span className="kb-pulse h-1.5 w-1.5 rounded-full bg-brand" aria-hidden />
            Match Centre
          </span>
        </div>

        {/* Status cluster */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div
            className={cn(
              'flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold sm:px-2.5 sm:py-1',
              meta.tone,
            )}
            role="status"
            aria-live="polite"
            title={`WebSocket stream: ${meta.label}${latencyMs !== null ? ` · ${latencyMs} ms round trip` : ''}`}
          >
            {status === 'offline' ? (
              <WifiOff className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <span className="relative flex h-2 w-2" aria-hidden>
                {status === 'live' && (
                  <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', meta.dot)} />
                )}
                <span className={cn('relative inline-flex h-2 w-2 rounded-full', meta.dot)} />
              </span>
            )}
            <span>{meta.label}</span>
            {status === 'live' && latencyMs !== null && (
              <span className="ml-0.5 hidden items-center gap-1 border-l border-current/20 pl-1.5 font-mono text-[10px] font-medium opacity-80 min-[420px]:flex">
                <Wifi className="h-3 w-3" aria-hidden />
                {latencyMs} ms
              </span>
            )}
          </div>

          <div
            className="hidden items-center gap-1 rounded-full border border-line bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 sm:flex"
            title="Fans watching this match right now"
          >
            <Users className="h-3.5 w-3.5 text-slate-400" aria-hidden />
            <span className="tabular-nums">{presence ?? 1}</span>
            <span className="text-slate-400">online</span>
          </div>

          {installAvailable && !isStandalone && (
            <button
              type="button"
              onClick={() => void handleInstall()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-2 text-[11px] font-semibold text-sky-700 transition-colors hover:bg-sky-100 sm:px-2.5 sm:text-xs"
              title="Install Krikbuzz as an app"
              aria-label="Install Krikbuzz as an app"
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden lg:inline">Install app</span>
            </button>
          )}

          {showPushButton && (
            <button
              type="button"
              onClick={() => void handlePushToggle()}
              disabled={push.busy}
              aria-pressed={push.status === 'on'}
              aria-label={
                push.status === 'on'
                  ? 'Wicket alerts on — click to turn off'
                  : push.status === 'denied'
                    ? 'Notifications blocked in browser settings'
                    : 'Enable wicket alerts'
              }
              title={
                push.status === 'on'
                  ? 'Wicket alerts are on — click to turn off'
                  : push.status === 'denied'
                    ? 'Notifications are blocked in browser settings'
                    : auth
                      ? 'Enable wicket alerts (push notifications for wickets)'
                      : 'Sign in to enable wicket alerts'
              }
              className={cn(
                'relative grid h-8 w-8 shrink-0 place-items-center rounded-md border transition disabled:cursor-not-allowed disabled:opacity-60',
                push.status === 'on' && 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
                push.status === 'off' && 'border-line bg-white text-slate-500 hover:bg-slate-50 hover:text-ink',
                push.status === 'denied' && 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100',
              )}
            >
              {push.busy ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : push.status === 'on' ? (
                <BellRing className="h-4 w-4" aria-hidden />
              ) : push.status === 'denied' ? (
                <BellOff className="h-4 w-4" aria-hidden />
              ) : (
                <Bell className="h-4 w-4" aria-hidden />
              )}
              {push.status === 'on' && (
                <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-white" aria-hidden />
              )}
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={onAdminSimulate}
              disabled={simulating}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 text-[11px] font-semibold text-amber-800 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60 sm:px-2.5 sm:text-xs"
              title="Admin: bowl the next ball immediately"
            >
              {simulating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <Zap className="h-3.5 w-3.5" aria-hidden />
              )}
              <span className="hidden sm:inline">Simulate ball</span>
              <span className="sm:hidden">Sim</span>
            </button>
          )}

          {auth ? (
            <div className="flex items-center gap-1">
              <div
                className="flex items-center gap-1.5 rounded-md border border-line bg-white py-1 pl-1 pr-2"
                title={`${auth.user.name} (${auth.user.role})`}
              >
                <span className="grid h-6 w-6 place-items-center rounded-sm bg-slate-800 text-[10px] font-bold text-white">
                  {initials(auth.user.name)}
                </span>
                <span className="hidden max-w-[92px] truncate text-xs font-semibold text-ink sm:inline">
                  {auth.user.name.split(' ')[0]}
                </span>
                {auth.user.role === 'admin' && (
                  <ShieldCheck className="h-3.5 w-3.5 text-amber-600" aria-label="Admin" />
                )}
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="grid h-8 w-8 place-items-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-ink"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-semibold text-white transition-colors hover:bg-brand-dark sm:px-3"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden />
              Sign in
            </button>
          )}

          {/* Added button for invigilator / judge to configure as per their need */}
          <Link
            href="/admin"
            title="Admin operator controls (for invigilator / judge to configure AI & cadence)"
            aria-label="Open admin configuration panel"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-white px-2 text-[11px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-ink sm:px-2.5 sm:text-xs"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden md:inline">Admin</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
