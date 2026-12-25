'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Crown, Loader2, Medal, RefreshCw, Trophy } from 'lucide-react';
import { getLeaderboard } from '@/lib/api';
import type { AuthState, LeaderboardEntry, LeaderboardResponse } from '@/lib/types';
import { cn } from '@/lib/format';

interface LeaderboardProps {
  matchId: string;
  auth: AuthState | null;
  /** Bumped by the live stream whenever prediction results are scored. */
  version: number;
  onNeedAuth: () => void;
}

function rankStyle(rank: number | null): string {
  if (rank === 1) return 'bg-gradient-to-br from-amber-200 to-yellow-500 text-slate-950 shadow-lg shadow-amber-500/20';
  if (rank === 2) return 'bg-gradient-to-br from-slate-200 to-slate-400 text-slate-950';
  if (rank === 3) return 'bg-gradient-to-br from-orange-300 to-amber-600 text-slate-950';
  return 'bg-white/5 text-slate-300 ring-1 ring-white/10';
}

function LeaderboardRow({ entry, isMe, pinned }: { entry: LeaderboardEntry; isMe: boolean; pinned?: boolean }) {
  return (
    <li
      className={cn(
        'flex items-center gap-3 rounded-2xl px-2.5 py-2 ring-1 transition',
        isMe
          ? 'bg-emerald-400/[0.08] ring-emerald-300/30'
          : pinned
            ? 'bg-white/[0.04] ring-white/10'
            : 'bg-white/[0.02] ring-white/5',
      )}
    >
      <span
        className={cn(
          'grid h-8 w-8 shrink-0 place-items-center rounded-xl text-xs font-black tabular-nums',
          rankStyle(entry.rank),
        )}
      >
        {entry.rank ?? '–'}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate text-sm font-semibold text-slate-100">
          <span className="truncate">{entry.name}</span>
          {isMe && (
            <span className="shrink-0 rounded-full bg-emerald-300/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-emerald-200">
              You
            </span>
          )}
          {entry.rank === 1 && <Crown className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-label="Leader" />}
        </p>
        <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
          {entry.exact} exact · {entry.near} near · {entry.scored} scored
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-base font-black tabular-nums text-white">{entry.points}</p>
        <p className="-mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">pts</p>
      </div>
    </li>
  );
}

export function Leaderboard({ matchId, auth, version, onNeedAuth }: LeaderboardProps) {
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const token = auth?.token ?? null;

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await getLeaderboard(matchId, token);
      if (id !== requestId.current) return;
      setData(res);
    } catch {
      if (id !== requestId.current) return;
      setError('Could not load the leaderboard. Check your connection.');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [matchId, token]);

  useEffect(() => {
    void load();
  }, [load, version]);

  const rows = data?.leaderboard ?? [];
  const me = data?.me;
  const meInRows = Boolean(me && rows.some((entry) => entry.userId === me.userId));

  return (
    <section
      aria-label="Fan leaderboard"
      className="relative overflow-hidden rounded-3xl border border-white/10 bg-white/[0.03] p-4 shadow-xl sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-400/15 text-amber-300 ring-1 ring-amber-300/25">
            <Trophy className="h-4.5 w-4.5" aria-hidden />
          </span>
          <div>
            <h2 className="text-sm font-bold tracking-tight text-white sm:text-base">Leaderboard</h2>
            <p className="mt-0.5 text-xs text-slate-400">Ranked by points, then exact hits.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="grid h-8 w-8 place-items-center rounded-full text-slate-400 transition hover:bg-white/5 hover:text-slate-100 disabled:opacity-60"
          title="Refresh leaderboard"
          aria-label="Refresh leaderboard"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
        </button>
      </div>

      <div className="mt-4">
        {error && !data && (
          <div className="rounded-2xl border border-rose-400/20 bg-rose-500/10 px-3.5 py-3 text-xs text-rose-200">
            {error}
            <button type="button" onClick={() => void load()} className="ml-2 font-semibold underline underline-offset-2">
              Retry
            </button>
          </div>
        )}

        {!data && loading && !error && (
          <ul className="space-y-2" aria-label="Loading leaderboard">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex animate-pulse items-center gap-3 rounded-2xl bg-white/[0.03] px-2.5 py-2.5">
                <span className="h-8 w-8 rounded-xl bg-white/10" />
                <span className="flex-1 space-y-1.5">
                  <span className="block h-3 w-1/2 rounded bg-white/10" />
                  <span className="block h-2 w-2/3 rounded bg-white/5" />
                </span>
                <span className="h-5 w-10 rounded bg-white/10" />
              </li>
            ))}
          </ul>
        )}

        {data && rows.length === 0 && (
          <div className="rounded-2xl border border-dashed border-white/10 px-4 py-6 text-center">
            <Medal className="mx-auto h-6 w-6 text-slate-600" aria-hidden />
            <p className="mt-2 text-sm font-semibold text-slate-300">No points on the board yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Be the first — lock a prediction for the next over and the first exact hit tops the table.
            </p>
            {!auth && (
              <button
                type="button"
                onClick={onNeedAuth}
                className="mt-3 inline-flex items-center rounded-full bg-emerald-300/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 ring-1 ring-emerald-300/30 transition hover:bg-emerald-300/25"
              >
                Sign in to play
              </button>
            )}
          </div>
        )}

        {data && rows.length > 0 && (
          <ol className="space-y-1.5">
            {rows.map((entry) => (
              <LeaderboardRow
                key={entry.userId}
                entry={entry}
                isMe={Boolean(auth && entry.userId === auth.user.id)}
              />
            ))}
          </ol>
        )}

        {data && auth && me && !meInRows && (
          <div className="mt-2 border-t border-white/5 pt-2">
            <ul>
              <LeaderboardRow entry={me} isMe pinned />
            </ul>
            <p className="mt-1.5 px-1 text-[11px] text-slate-500">
              {me.scored === 0
                ? 'You have not scored a prediction yet — the next open over is your chance.'
                : 'Your row is pinned below the top fans.'}
            </p>
          </div>
        )}

        {data && !auth && rows.length > 0 && (
          <button
            type="button"
            onClick={onNeedAuth}
            className="mt-3 w-full rounded-2xl bg-white/[0.05] px-4 py-2.5 text-xs font-semibold text-slate-200 ring-1 ring-white/10 transition hover:bg-white/10"
          >
            Sign in to track your rank
          </button>
        )}
      </div>
    </section>
  );
}
