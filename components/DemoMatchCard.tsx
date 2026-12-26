'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Lock, Target } from 'lucide-react';
import { getMatches } from '@/lib/api';
import type { MatchSummary } from '@/lib/types';
import { cn, teamTone } from '@/lib/format';

interface DemoMatchCardProps {
  initial: MatchSummary | null;
}

/**
 * Sidebar card for the interactive demo match. Keeps the score fresh by polling
 * `GET /api/matches` every 7 s while the tab is visible (the match centre itself uses WebSocket).
 */
export function DemoMatchCard({ initial }: DemoMatchCardProps) {
  const [match, setMatch] = useState<MatchSummary | null>(initial);
  const [unavailable, setUnavailable] = useState(false);
  const aliveRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const res = await getMatches();
      if (!aliveRef.current) return;
      const next = res.matches.find((item) => item.id === 'demo') ?? res.matches[0] ?? null;
      if (next) {
        setMatch(next);
        setUnavailable(false);
      }
    } catch {
      if (aliveRef.current) setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    if (!initial) void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 7000);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      aliveRef.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [initial, refresh]);

  return (
    <section aria-label="Krikbuzz demo match" className="overflow-hidden rounded-lg border border-line bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-line bg-slate-50 px-4 py-2.5">
        <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500">
          Krikbuzz Match Centre
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand">
          <span className="kb-pulse h-1.5 w-1.5 rounded-full bg-brand" aria-hidden />
          Live
        </span>
      </div>

      {match ? (
        <div className="px-4 py-4">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-sm font-bold text-ink">{match.name}</p>
            <span className="shrink-0 text-[11px] text-slate-500">
              {match.innings === 1 ? '1st innings' : '2nd innings'} · {match.score.overs} ov
            </span>
          </div>

          <div className="mt-3 flex items-center gap-3">
            {([match.teams.a, match.teams.b] as const).map((team, index) => (
              <span
                key={`${team}-${index}`}
                className={cn(
                  'grid h-6 min-w-12 place-items-center rounded px-1.5 text-[11px] font-bold tracking-wide',
                  teamTone(team),
                )}
              >
                {team.split(/\s+/)[0].slice(0, 3).toUpperCase()}
              </span>
            ))}
            <span className="text-[11px] font-medium text-slate-400">T20 demo</span>
          </div>

          <div className="mt-2.5 flex items-end justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                {match.innings === 1 ? match.teams.a : match.teams.b} batting
              </p>
              <p className="mt-0.5 text-[32px] font-bold leading-none tracking-tight tabular-nums text-ink">
                {match.score.runs}
                <span className="text-slate-300">/</span>
                {match.score.wickets}
              </p>
            </div>
            <div className="text-right text-[11px] leading-relaxed text-slate-500">
              <p>Run rate {match.score.runRate.toFixed(2)}</p>
              {match.target !== null && match.runsNeeded !== null && (
                <p className="inline-flex items-center gap-1 font-semibold text-amber-700">
                  <Target className="h-3 w-3" aria-hidden />
                  {match.runsNeeded === 0
                    ? 'Chased down'
                    : `Need ${match.runsNeeded} off ${match.ballsRemaining}`}
                </p>
              )}
            </div>
          </div>

          <div className="mt-3.5 flex items-center gap-2 border-t border-line pt-3 text-[12px]">
            {match.prediction.open ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden />
                <span className="font-semibold text-emerald-700">
                  Predictions open
                  {match.prediction.over !== null ? ` for over ${match.prediction.over + 1}` : ''}
                </span>
              </>
            ) : (
              <>
                <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                <span className="text-slate-500">Predictions locked until the next over</span>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="px-4 py-4 text-[13px] leading-relaxed text-slate-500">
          {unavailable
            ? 'The demo match is taking a moment to wake up. Open the match centre to try again.'
            : 'Loading the demo match…'}
        </div>
      )}

      <div className="border-t border-line px-4 py-3">
        <Link
          href="/match/demo"
          className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-md bg-brand px-4 text-[13px] font-semibold text-white transition-colors hover:bg-brand-dark"
        >
          Open Match Centre
          <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
        <p className="mt-2 text-center text-[11px] text-slate-500">
          Ball-by-ball · Predict overs · Fan chat · Ask the match
        </p>
      </div>
    </section>
  );
}
