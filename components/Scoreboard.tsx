'use client';

import { CircleDot, Gauge, Target } from 'lucide-react';
import type { MatchSummary, WireBall } from '@/lib/types';
import { ballBadge, ballTitle, cn, teamCode, teamTone } from '@/lib/format';
import { TimeAgo } from './TimeAgo';

interface ScoreboardProps {
  match: MatchSummary;
  balls: WireBall[];
}

export function Scoreboard({ match, balls }: ScoreboardProps) {
  const battingKey: 'a' | 'b' = match.innings === 1 ? 'a' : 'b';
  const bowlingKey: 'a' | 'b' = battingKey === 'a' ? 'b' : 'a';
  const battingName = match.teams[battingKey];
  const bowlingName = match.teams[bowlingKey];
  const recent = balls.filter((ball) => ball.cycle === match.cycle).slice(-12);
  const inningsLabel = match.innings === 1 ? '1st innings' : '2nd innings';
  const overNow = Math.min(20, Math.floor(match.score.legalBalls / 6) + 1);
  const chasing = match.target !== null && match.runsNeeded !== null;

  return (
    <section aria-label="Live scoreboard" className="overflow-hidden rounded-lg border border-line bg-white shadow-sm">
      {/* Series / match strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-slate-50 px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-brand">Krikbuzz Demo</span>
          <span className="text-slate-300" aria-hidden>
            ·
          </span>
          <span className="truncate text-[12px] font-medium text-slate-600">{match.name}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="rounded-sm border border-line bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600">
            {inningsLabel}
          </span>
          <span className="rounded-sm border border-line bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-500">
            Over {overNow} / 20
          </span>
        </div>
      </div>

      <div className="p-4 sm:p-6">
        {/* Teams */}
        <div className="flex flex-wrap items-center gap-2">
          {([battingKey, bowlingKey] as const).map((key, index) => (
            <div key={key} className="flex items-center gap-2">
              {index === 1 && (
                <span className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">vs</span>
              )}
              <span
                className={cn(
                  'grid h-8 min-w-12 place-items-center rounded px-2 text-xs font-black tracking-wider',
                  teamTone(match.teams[key]),
                  key === bowlingKey && 'opacity-60',
                )}
              >
                {teamCode(match.teams[key])}
              </span>
              {key === battingKey && (
                <span className="hidden text-[12px] font-medium text-slate-500 sm:inline">{battingName} batting</span>
              )}
            </div>
          ))}
        </div>

        {/* Score */}
        <div className="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-brand">
              <CircleDot className="h-3.5 w-3.5" aria-hidden />
              {battingName} batting
            </p>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-6xl font-black leading-none tracking-tight text-ink tabular-nums sm:text-7xl">
                {match.score.runs}
                <span className="text-slate-300">/</span>
                {match.score.wickets}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              vs {bowlingName} · <TimeAgo iso={match.lastBallAt} prefix="last ball " />
            </p>
          </div>

          <div className="flex items-stretch gap-2">
            <div className="min-w-[92px] rounded-md border border-line bg-slate-50 px-3.5 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Overs</p>
              <p className="mt-0.5 text-xl font-bold tabular-nums text-ink">
                {match.score.overs}
                <span className="text-sm font-semibold text-slate-400"> / 20</span>
              </p>
            </div>
            <div className="min-w-[92px] rounded-md border border-line bg-slate-50 px-3.5 py-2.5">
              <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <Gauge className="h-3 w-3" aria-hidden /> Run rate
              </p>
              <p className="mt-0.5 text-xl font-bold tabular-nums text-ink">
                {match.score.runRate.toFixed(2)}
              </p>
            </div>
          </div>
        </div>

        {/* Chase equation */}
        {chasing && (
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm">
            <span className="flex items-center gap-1.5 font-semibold text-amber-900">
              <Target className="h-4 w-4 text-amber-600" aria-hidden />
              {match.runsNeeded === 0
                ? `${battingName} have chased it down!`
                : `${battingName} need ${match.runsNeeded} run${match.runsNeeded === 1 ? '' : 's'} from ${match.ballsRemaining} ball${match.ballsRemaining === 1 ? '' : 's'}`}
            </span>
            <span className="text-amber-800/70">
              Target {match.target}
              {match.requiredRate !== null && match.ballsRemaining > 0
                ? ` · required rate ${match.requiredRate.toFixed(2)}`
                : ''}
            </span>
          </div>
        )}

        {/* Recent balls */}
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">Recent balls</p>
            <span className="text-[10px] font-medium text-slate-400">newest on the right</span>
          </div>
          {recent.length === 0 ? (
            <p className="rounded-md border border-dashed border-line px-3 py-3 text-xs text-slate-500">
              Waiting for the first ball of this cycle…
            </p>
          ) : (
            <ol className="flex flex-wrap items-center gap-1.5" aria-label="Recent deliveries">
              {recent.map((ball, index) => {
                const badge = ballBadge(ball);
                return (
                  <li key={ball.seq} title={`${ballTitle(ball)}${ball.commentary ? ` — ${ball.commentary}` : ''}`}>
                    <span
                      className={cn(
                        'grid h-8 w-8 place-items-center rounded-full text-xs font-bold ring-1 tabular-nums sm:h-9 sm:w-9 sm:text-sm',
                        badge.className,
                        index === recent.length - 1 && 'ring-2 ring-ink/50 ring-offset-2',
                      )}
                    >
                      {badge.label}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {/* At the crease */}
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-3.5 text-xs">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-ink">
              {match.striker} <span className="text-emerald-600">*</span>
            </span>
            <span className="text-slate-500">{match.nonStriker}</span>
          </div>
          <div className="flex items-center gap-1.5 text-slate-500">
            <span className="rounded-sm bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Bowling
            </span>
            <span className="font-semibold text-ink">{match.bowler}</span>
          </div>
          {match.lastWicket && (
            <span
              className="ml-auto hidden max-w-[46%] truncate text-[11px] text-slate-400 sm:block"
              title={match.lastWicket}
            >
              Last wicket: {match.lastWicket}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
