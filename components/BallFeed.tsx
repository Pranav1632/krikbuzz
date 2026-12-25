'use client';

import { Loader2, Radio } from 'lucide-react';
import type { MatchSummary, WireBall } from '@/lib/types';
import { ballBadge, ballHeadline, cn } from '@/lib/format';

interface BallFeedProps {
  balls: WireBall[];
  match: MatchSummary;
}

function headlineTone(ball: WireBall): string {
  if (ball.isWicket) return 'text-rose-300';
  if (ball.batRuns === 6) return 'text-fuchsia-300';
  if (ball.batRuns === 4) return 'text-sky-300';
  if (ball.extraType) return 'text-amber-200';
  if (ball.runs === 0) return 'text-slate-300';
  return 'text-emerald-200';
}

export function BallFeed({ balls, match }: BallFeedProps) {
  const cycleBalls = balls
    .filter((ball) => ball.cycle === match.cycle)
    .slice(-30)
    .reverse();

  return (
    <section
      aria-label="Live ball-by-ball feed"
      className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 shadow-xl sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-400/15 text-sky-300 ring-1 ring-sky-300/25">
            <Radio className="h-4.5 w-4.5" aria-hidden />
          </span>
          <div>
            <h2 className="text-sm font-bold tracking-tight text-white sm:text-base">Ball by ball</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Every delivery, newest first — with grounded commentary.
            </p>
          </div>
        </div>
        <span className="hidden shrink-0 rounded-full bg-white/5 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 ring-1 ring-white/10 sm:inline">
          {cycleBalls.length} shown
        </span>
      </div>

      {cycleBalls.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-white/10 px-4 py-8 text-center">
          <Loader2 className="mx-auto h-5 w-5 animate-spin text-slate-500" aria-hidden />
          <p className="mt-2 text-sm font-semibold text-slate-300">Waiting for the first ball</p>
          <p className="mt-1 text-xs text-slate-500">
            The live simulator bowls about once every two seconds — this feed fills itself.
          </p>
        </div>
      ) : (
        <ol className="kb-scroll mt-4 max-h-[540px] space-y-2 overflow-y-auto pr-1" aria-live="off">
          {cycleBalls.map((ball, index) => {
            const badge = ballBadge(ball);
            const isNewest = index === 0;
            return (
              <li
                key={ball.seq}
                className={cn(
                  'flex gap-3 rounded-2xl px-3 py-2.5 ring-1',
                  isNewest && 'kb-ball-in',
                  ball.isWicket
                    ? 'bg-rose-500/[0.07] ring-rose-400/25'
                    : ball.batRuns === 6
                      ? 'bg-fuchsia-500/[0.05] ring-fuchsia-300/20'
                      : ball.batRuns === 4
                        ? 'bg-sky-400/[0.05] ring-sky-300/20'
                        : 'bg-white/[0.02] ring-white/5',
                )}
              >
                <div className="flex w-11 shrink-0 flex-col items-center gap-1.5">
                  <span className="font-mono text-[10px] tabular-nums text-slate-500">
                    {ball.over}.{ball.ballInOver}
                  </span>
                  <span
                    className={cn(
                      'grid h-9 w-9 place-items-center rounded-full text-xs font-black ring-1 tabular-nums',
                      badge.className,
                    )}
                  >
                    {badge.label}
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className={cn('truncate text-sm font-bold', headlineTone(ball))}>
                      {ballHeadline(ball)}
                    </p>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                      {ball.score.runs}/{ball.score.wickets}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {ball.bowler} to {ball.batter}
                    {ball.dismissed ? ` · ${ball.dismissed} out` : ''}
                  </p>
                  {ball.commentary ? (
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{ball.commentary}</p>
                  ) : (
                    <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-slate-500">
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      Commentary on its way…
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
