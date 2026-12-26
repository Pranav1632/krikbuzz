'use client';

import { Loader2, Radio } from 'lucide-react';
import type { MatchSummary, WireBall } from '@/lib/types';
import { ballBadge, ballHeadline, cn } from '@/lib/format';

interface BallFeedProps {
  balls: WireBall[];
  match: MatchSummary;
}

function headlineTone(ball: WireBall): string {
  if (ball.isWicket) return 'text-red-700';
  if (ball.batRuns === 6) return 'text-emerald-700';
  if (ball.batRuns === 4) return 'text-blue-700';
  if (ball.extraType) return 'text-amber-700';
  if (ball.runs === 0) return 'text-slate-600';
  return 'text-ink';
}

export function BallFeed({ balls, match }: BallFeedProps) {
  const cycleBalls = balls
    .filter((ball) => ball.cycle === match.cycle)
    .slice(-30)
    .reverse();

  return (
    <section aria-label="Live ball-by-ball feed" className="rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-600 ring-1 ring-line">
            <Radio className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-ink">Ball by ball</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Every delivery, newest first — with grounded commentary.
            </p>
          </div>
        </div>
        <span className="hidden shrink-0 rounded-sm bg-slate-100 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 sm:inline">
          {cycleBalls.length} shown
        </span>
      </div>

      {cycleBalls.length === 0 ? (
        <div className="mt-4 rounded-md border border-dashed border-line px-4 py-8 text-center">
          <Loader2 className="mx-auto h-5 w-5 animate-spin text-slate-400" aria-hidden />
          <p className="mt-2 text-sm font-semibold text-slate-700">Waiting for the first ball</p>
          <p className="mt-1 text-xs text-slate-500">
            The demo simulator bowls about once every 45 seconds — this feed fills itself.
          </p>
        </div>
      ) : (
        <ol className="kb-scroll mt-3 max-h-[540px] space-y-2 overflow-y-auto pr-1" aria-live="off">
          {cycleBalls.map((ball, index) => {
            const badge = ballBadge(ball);
            const isNewest = index === 0;
            return (
              <li
                key={ball.seq}
                className={cn(
                  'flex gap-3 rounded-md border px-3 py-2.5',
                  isNewest && 'kb-ball-in',
                  ball.isWicket
                    ? 'border-red-200 bg-red-50/60'
                    : ball.batRuns === 6
                      ? 'border-emerald-200 bg-emerald-50/60'
                      : ball.batRuns === 4
                        ? 'border-blue-200 bg-blue-50/50'
                        : 'border-line bg-white',
                )}
              >
                <div className="flex w-11 shrink-0 flex-col items-center gap-1.5">
                  <span className="font-mono text-[10px] tabular-nums text-slate-500">
                    {ball.over}.{ball.ballInOver}
                  </span>
                  <span
                    className={cn(
                      'grid h-9 w-9 place-items-center rounded-full text-xs font-bold ring-1 tabular-nums',
                      badge.className,
                    )}
                  >
                    {badge.label}
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className={cn('truncate text-sm font-bold', headlineTone(ball))}>{ballHeadline(ball)}</p>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-500">
                      {ball.score.runs}/{ball.score.wickets}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {ball.bowler} to {ball.batter}
                    {ball.dismissed ? ` · ${ball.dismissed} out` : ''}
                  </p>
                  {ball.commentary ? (
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-700">{ball.commentary}</p>
                  ) : (
                    <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-slate-400">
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
