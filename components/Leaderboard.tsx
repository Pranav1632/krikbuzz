'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Crown, Loader2, Medal, RefreshCw, Trophy } from 'lucide-react';
import { getLeaderboard } from '@/lib/api';
import type { AuthState, LeaderboardEntry, LeaderboardResponse } from '@/lib/types';
import { loadLeaderboardSnapshot, saveLeaderboardSnapshot } from '@/lib/offline';
import { cn } from '@/lib/format';

interface LeaderboardProps {
  matchId: string;
  auth: AuthState | null;
  /** Bumped by the live stream whenever prediction results are scored. */
  version: number;
  onNeedAuth: () => void;
}

function rankStyle(rank: number | null): string {
  if (rank === 1) return 'bg-amber-400 text-amber-950';
  if (rank === 2) return 'bg-slate-300 text-slate-800';
  if (rank === 3) return 'bg-orange-300 text-orange-950';
  return 'bg-slate-100 text-slate-600';
}

function LeaderboardRow({ entry, isMe, pinned }: { entry: LeaderboardEntry; isMe: boolean; pinned?: boolean }) {
  return (
    <li
      className={cn(
        'flex items-center gap-3 rounded-md border px-2.5 py-2',
        isMe
          ? 'border-emerald-200 bg-emerald-50'
          : pinned
            ? 'border-line bg-slate-50'
            : 'border-transparent bg-white',
      )}
    >
      <span
        className={cn(
          'grid h-8 w-8 shrink-0 place-items-center rounded-sm text-xs font-black tabular-nums',
          rankStyle(entry.rank),
        )}
      >
        {entry.rank ?? '–'}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate text-sm font-semibold text-ink">
          <span className="truncate">{entry.name}</span>
          {isMe && (
            <span className="shrink-0 rounded-sm bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white">
              You
            </span>
          )}
          {entry.rank === 1 && <Crown className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-label="Leader" />}
        </p>
        <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
          {entry.exact} exact · {entry.near} near · {entry.scored} scored
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-base font-black tabular-nums text-ink">{entry.points}</p>
        <p className="-mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">pts</p>
      </div>
    </li>
  );
}

export function Leaderboard({ matchId, auth, version, onNeedAuth }: LeaderboardProps) {
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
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
      setCachedAt(null);
      saveLeaderboardSnapshot(matchId, res);
    } catch {
      if (id !== requestId.current) return;
      // Offline / network failure: fall back to the last saved leaderboard for this match.
      const snapshot = loadLeaderboardSnapshot(matchId);
      if (snapshot) {
        setData(snapshot.data);
        setCachedAt(snapshot.savedAt);
        setError(null);
      } else {
        setError('Could not load the leaderboard. Check your connection.');
      }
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
    <section aria-label="Fan leaderboard" className="rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-amber-50 text-amber-600 ring-1 ring-amber-100">
            <Trophy className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-ink">Leaderboard</h2>
            <p className="mt-0.5 text-xs text-slate-500">Ranked by points, then exact hits.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="grid h-8 w-8 place-items-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-ink disabled:opacity-60"
          title="Refresh leaderboard"
          aria-label="Refresh leaderboard"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
        </button>
      </div>

      {cachedAt && (
        <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800">
          Offline — showing the last saved leaderboard from {new Date(cachedAt).toLocaleTimeString()}.
        </p>
      )}

      <div className="mt-3">
        {error && !data && (
          <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-3 text-xs text-red-700">
            {error}
            <button type="button" onClick={() => void load()} className="ml-2 font-semibold underline underline-offset-2">
              Retry
            </button>
          </div>
        )}

        {!data && loading && !error && (
          <ul className="space-y-2" aria-label="Loading leaderboard">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex animate-pulse items-center gap-3 rounded-md bg-slate-50 px-2.5 py-2.5">
                <span className="h-8 w-8 rounded-sm bg-slate-200" />
                <span className="flex-1 space-y-1.5">
                  <span className="block h-3 w-1/2 rounded bg-slate-200" />
                  <span className="block h-2 w-2/3 rounded bg-slate-100" />
                </span>
                <span className="h-5 w-10 rounded bg-slate-200" />
              </li>
            ))}
          </ul>
        )}

        {data && rows.length === 0 && (
          <div className="rounded-md border border-dashed border-line px-4 py-6 text-center">
            <Medal className="mx-auto h-6 w-6 text-slate-300" aria-hidden />
            <p className="mt-2 text-sm font-semibold text-slate-700">No points on the board yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Be the first — lock a prediction for the next over and the first exact hit tops the table.
            </p>
            {!auth && (
              <button
                type="button"
                onClick={onNeedAuth}
                className="mt-3 inline-flex h-8 items-center rounded-md bg-brand px-3 text-xs font-semibold text-white transition-colors hover:bg-brand-dark"
              >
                Sign in to play
              </button>
            )}
          </div>
        )}

        {data && rows.length > 0 && (
          <ol className="space-y-1">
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
          <div className="mt-2 border-t border-line pt-2">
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
            className="mt-3 h-9 w-full rounded-md border border-line bg-white px-4 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-400 hover:text-ink"
          >
            Sign in to track your rank
          </button>
        )}
      </div>
    </section>
  );
}
