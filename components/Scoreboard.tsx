'use client';

import { CircleDot, Gauge, Target } from 'lucide-react';
import type { MatchSummary, WireBall } from '@/lib/types';
import { ballBadge, ballTitle, cn, teamCode } from '@/lib/format';
import { TimeAgo } from './TimeAgo';

interface ScoreboardProps {
  match: MatchSummary;
  balls: WireBall[];
}

const TEAM_THEME: Record<'a' | 'b', string> = {
  a: 'from-amber-300 to-orange-500 text-slate-950',
  b: 'from-sky-300 to-indigo-500 text-slate-950',
};

function padWickets(wickets: number): string {
  return `${wickets}`;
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
    <section
      aria-label="Live scoreboard"
      className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-[#0e1729] via-[#0a1120] to-[#070b14] shadow-[0_24px_80px_-30px_rgba(16,185,129,0.35)]"
    >
      {/* Stadium-at-night glow */}
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-28 h-72 w-72 rounded-full bg-emerald-400/20 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-20 h-72 w-72 rounded-full bg-sky-500/15 blur-3xl" />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.06]"
        style={{
          backgroundImage:
            'radial-gradient(circle at 1px 1px, white 1px, transparent 0)',
          backgroundSize: '22px 22px',
        }}
      />

      <div className="relative p-4 sm:p-6">
        {/* Teams + innings */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'grid h-8 min-w-12 place-items-center rounded-lg bg-gradient-to-br px-2 text-xs font-black tracking-wider shadow-lg',
                TEAM_THEME.a,
                battingKey !== 'a' && 'opacity-55',
              )}
            >
              {teamCode(match.teams.a)}
            </span>
            <span className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">vs</span>
            <span
              className={cn(
                'grid h-8 min-w-12 place-items-center rounded-lg bg-gradient-to-br px-2 text-xs font-black tracking-wider shadow-lg',
                TEAM_THEME.b,
                battingKey !== 'b' && 'opacity-55',
              )}
            >
              {teamCode(match.teams.b)}
            </span>
            <span className="ml-1 hidden text-xs font-medium text-slate-400 sm:inline">
              {match.name}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="rounded-full bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-300 ring-1 ring-white/10">
              {inningsLabel}
            </span>
            <span className="rounded-full bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-400 ring-1 ring-white/10">
              Over {overNow} / 20
            </span>
          </div>
        </div>

        {/* Score */}
        <div className="mt-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div>
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300/90">
              <CircleDot className="h-3.5 w-3.5" aria-hidden />
              {battingName} batting
            </p>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-6xl font-black leading-none tracking-tight text-white tabular-nums sm:text-7xl">
                {match.score.runs}
                <span className="text-slate-500">/</span>
                {padWickets(match.score.wickets)}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-400">
              vs {bowlingName} · <TimeAgo iso={match.lastBallAt} prefix="last ball " />
            </p>
          </div>

          <div className="flex items-stretch gap-2">
            <div className="min-w-[86px] rounded-2xl bg-white/[0.04] px-3.5 py-2.5 ring-1 ring-white/10">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Overs</p>
              <p className="mt-0.5 text-xl font-black tabular-nums text-white">
                {match.score.overs}
                <span className="text-sm font-semibold text-slate-500"> / 20</span>
              </p>
            </div>
            <div className="min-w-[86px] rounded-2xl bg-white/[0.04] px-3.5 py-2.5 ring-1 ring-white/10">
              <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <Gauge className="h-3 w-3" aria-hidden /> Run rate
              </p>
              <p className="mt-0.5 text-xl font-black tabular-nums text-white">
                {match.score.runRate.toFixed(2)}
              </p>
            </div>
          </div>
        </div>

        {/* Chase equation */}
        {chasing && (
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border border-amber-300/20 bg-amber-400/[0.07] px-3.5 py-2.5 text-sm">
            <span className="flex items-center gap-1.5 font-semibold text-amber-200">
              <Target className="h-4 w-4" aria-hidden />
              {match.runsNeeded === 0
                ? `${battingName} have chased it down!`
                : `${battingName} need ${match.runsNeeded} run${match.runsNeeded === 1 ? '' : 's'} from ${match.ballsRemaining} ball${match.ballsRemaining === 1 ? '' : 's'}`}
            </span>
            <span className="text-amber-100/60">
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
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
              Recent balls
            </p>
            <span className="text-[10px] font-medium text-slate-600">newest on the right</span>
          </div>
          {recent.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/10 px-3 py-3 text-xs text-slate-500">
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
                        'grid h-8 w-8 place-items-center rounded-full text-xs font-black ring-1 tabular-nums sm:h-9 sm:w-9 sm:text-sm',
                        badge.className,
                        index === recent.length - 1 && 'ring-2 ring-white/70 ring-offset-2 ring-offset-[#0a1120]',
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
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/5 pt-3.5 text-xs">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-slate-200">
              {match.striker} <span className="text-emerald-300">*</span>
            </span>
            <span className="text-slate-400">{match.nonStriker}</span>
          </div>
          <div className="flex items-center gap-1.5 text-slate-400">
            <span className="rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 ring-1 ring-white/10">
              Bowling
            </span>
            <span className="font-semibold text-slate-200">{match.bowler}</span>
          </div>
          {match.lastWicket && (
            <span className="ml-auto hidden max-w-[46%] truncate text-[11px] text-slate-500 sm:block" title={match.lastWicket}>
              Last wicket: {match.lastWicket}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
