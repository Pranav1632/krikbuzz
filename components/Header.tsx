'use client';

import { Loader2, LogIn, LogOut, ShieldCheck, Users, Wifi, WifiOff, Zap } from 'lucide-react';
import type { AuthState } from '@/lib/types';
import type { StreamStatus } from '@/hooks/useMatchStream';
import { cn, initials } from '@/lib/format';

interface HeaderProps {
  status: StreamStatus;
  latencyMs: number | null;
  presence: number | null;
  auth: AuthState | null;
  simulating: boolean;
  onOpenAuth: () => void;
  onSignOut: () => void;
  onAdminSimulate: () => void;
}

const STATUS_META: Record<StreamStatus, { label: string; tone: string; dot: string }> = {
  live: { label: 'Live', tone: 'text-emerald-300 bg-emerald-400/10 ring-emerald-400/30', dot: 'bg-emerald-400' },
  connecting: { label: 'Connecting', tone: 'text-amber-200 bg-amber-400/10 ring-amber-300/30', dot: 'bg-amber-300' },
  reconnecting: { label: 'Reconnecting', tone: 'text-amber-200 bg-amber-400/10 ring-amber-300/30', dot: 'bg-amber-300' },
  offline: { label: 'Offline', tone: 'text-rose-200 bg-rose-500/10 ring-rose-400/30', dot: 'bg-rose-400' },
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
}: HeaderProps) {
  const meta = STATUS_META[status];
  const isAdmin = auth?.user.role === 'admin';

  return (
    <header className="sticky top-0 z-30 border-b border-white/5 bg-[#05070d]/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-4 sm:px-6 sm:py-3">
        {/* Brand */}
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="relative grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-emerald-300 via-teal-400 to-sky-500 text-slate-950 shadow-lg shadow-emerald-500/20">
            <span className="text-base font-black tracking-tighter">K</span>
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-[#05070d]" />
          </div>
          <div className="min-w-0 leading-tight">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-black tracking-[0.16em] text-white sm:text-base">KRIKBUZZ</span>
              <span className="rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-rose-300 ring-1 ring-rose-400/30">
                Live
              </span>
            </div>
            <p className="hidden truncate text-[11px] font-medium text-slate-400 sm:block">
              Real-time cricket match centre
            </p>
          </div>
        </div>

        {/* Status cluster */}
        <div className="flex items-center gap-1.5 sm:gap-2.5">
          <div
            className={cn(
              'flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 sm:text-xs',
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
                  <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-70', meta.dot)} />
                )}
                <span className={cn('relative inline-flex h-2 w-2 rounded-full', meta.dot)} />
              </span>
            )}
            <span>{meta.label}</span>
            {status === 'live' && latencyMs !== null && (
              <span className="ml-0.5 hidden items-center gap-1 border-l border-white/15 pl-1.5 font-mono text-[11px] font-medium opacity-90 min-[420px]:flex">
                <Wifi className="h-3 w-3" aria-hidden />
                {latencyMs} ms
              </span>
            )}
          </div>

          <div
            className="hidden items-center gap-1 rounded-full bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-300 ring-1 ring-white/10 sm:flex"
            title="Fans watching this match right now"
          >
            <Users className="h-3.5 w-3.5 text-slate-400" aria-hidden />
            <span className="tabular-nums">{presence ?? 1}</span>
            <span className="text-slate-500">online</span>
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={onAdminSimulate}
              disabled={simulating}
              className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 ring-1 ring-amber-300/30 transition hover:bg-amber-400/25 disabled:cursor-not-allowed disabled:opacity-60 sm:text-xs"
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
            <div className="flex items-center gap-1.5">
              <div
                className="flex items-center gap-1.5 rounded-full bg-white/5 py-1 pl-1 pr-2 ring-1 ring-white/10"
                title={`${auth.user.name} (${auth.user.role})`}
              >
                <span className="grid h-6 w-6 place-items-center rounded-full bg-gradient-to-br from-emerald-300 to-sky-400 text-[10px] font-black text-slate-950">
                  {initials(auth.user.name)}
                </span>
                <span className="hidden max-w-[92px] truncate text-xs font-semibold text-slate-100 sm:inline">
                  {auth.user.name.split(' ')[0]}
                </span>
                {auth.user.role === 'admin' && (
                  <ShieldCheck className="h-3.5 w-3.5 text-amber-300" aria-label="Admin" />
                )}
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="grid h-8 w-8 place-items-center rounded-full text-slate-400 transition hover:bg-white/5 hover:text-slate-100"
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
              className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-emerald-300 to-teal-300 px-3 py-1.5 text-xs font-bold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110 active:scale-[0.98]"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden />
              Sign in
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
