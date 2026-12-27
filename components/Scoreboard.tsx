'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, CircleDot, ClipboardList, Gauge, Sparkles, Target, X } from 'lucide-react';
import type { MatchSummary, WireBall } from '@/lib/types';
import { ballBadge, ballTitle, cn, teamCode, teamTone } from '@/lib/format';
import { TimeAgo } from './TimeAgo';

interface ScoreboardProps {
  match: MatchSummary;
  balls: WireBall[];
}

interface BatterRow {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  dismissal: string | null;
}

interface BowlerRow {
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  wides: number;
  noBalls: number;
}

interface InningsCard {
  batters: BatterRow[];
  bowlers: BowlerRow[];
  extras: { total: number; wides: number; noBalls: number; byes: number; legByes: number };
  fow: Array<{ label: string; seq: number }>;
  ballCount: number;
}

function formatBallsAsOvers(legalBalls: number): string {
  const whole = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${whole}.${rem}`;
}

function computeInningsCard(balls: WireBall[]): InningsCard {
  const batterMap = new Map<string, BatterRow>();
  const bowlerMap = new Map<string, BowlerRow>();
  const extras = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  const fow: Array<{ label: string; seq: number }> = [];

  const ensureBatter = (name: string): BatterRow => {
    let row = batterMap.get(name);
    if (!row) {
      row = { name, runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: null };
      batterMap.set(name, row);
    }
    return row;
  };

  const ensureBowler = (name: string): BowlerRow => {
    let row = bowlerMap.get(name);
    if (!row) {
      row = { name, legalBalls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0 };
      bowlerMap.set(name, row);
    }
    return row;
  };

  for (const ball of balls) {
    const bat = ensureBatter(ball.batter);
    ensureBatter(ball.nonStriker);
    const bowl = ensureBowler(ball.bowler);

    bat.runs += ball.batRuns;
    if (ball.extraType !== 'wide') bat.balls += 1;
    if (ball.batRuns === 4) bat.fours += 1;
    if (ball.batRuns === 6) bat.sixes += 1;

    if (ball.isLegal) bowl.legalBalls += 1;
    const chargedToBowler =
      ball.extraType === 'bye' || ball.extraType === 'legbye' ? ball.batRuns : ball.runs;
    bowl.runs += chargedToBowler;
    if (ball.extraType === 'wide') {
      extras.wides += ball.extraRuns;
      extras.total += ball.extraRuns;
      bowl.wides += 1;
    } else if (ball.extraType === 'noball') {
      extras.noBalls += ball.extraRuns;
      extras.total += ball.extraRuns;
      bowl.noBalls += 1;
    } else if (ball.extraType === 'bye') {
      extras.byes += ball.extraRuns;
      extras.total += ball.extraRuns;
    } else if (ball.extraType === 'legbye') {
      extras.legByes += ball.extraRuns;
      extras.total += ball.extraRuns;
    }

    if (ball.isWicket) {
      bowl.wickets += 1;
      const outName = ball.dismissed || ball.batter;
      const outRow = ensureBatter(outName);
      const how = ball.wicketType === 'caught'
        ? `c & b ${ball.bowler}`
        : ball.wicketType === 'lbw'
          ? `lbw b ${ball.bowler}`
          : ball.wicketType === 'stumped'
            ? `st b ${ball.bowler}`
            : `b ${ball.bowler}`;
      outRow.dismissal = how;
      fow.push({
        label: `${ball.score.runs}/${ball.score.wickets} (${outName}, ${ball.score.overs})`,
        seq: ball.seq,
      });
    }
  }

  return {
    batters: Array.from(batterMap.values()),
    bowlers: Array.from(bowlerMap.values()),
    extras,
    fow,
    ballCount: balls.length,
  };
}

function formatOverBall(ball: WireBall): string {
  return `${ball.over}.${ball.ballInOver}`;
}

export function Scoreboard({ match, balls }: ScoreboardProps) {
  const battingKey: 'a' | 'b' = match.innings === 1 ? 'a' : 'b';
  const bowlingKey: 'a' | 'b' = battingKey === 'a' ? 'b' : 'a';
  const battingName = match.teams[battingKey];
  const bowlingName = match.teams[bowlingKey];
  const cycleBalls = useMemo(
    () => balls.filter((ball) => ball.cycle === match.cycle),
    [balls, match.cycle],
  );
  const recent = useMemo(() => cycleBalls.slice(-12), [cycleBalls]);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [showScorecard, setShowScorecard] = useState(true);
  const [cardInnings, setCardInnings] = useState<number | null>(null);

  const innings1Balls = useMemo(
    () => cycleBalls.filter((b) => b.innings === 1),
    [cycleBalls],
  );
  const innings2Balls = useMemo(
    () => cycleBalls.filter((b) => b.innings === 2),
    [cycleBalls],
  );
  const currentInningsCard = useMemo(
    () => computeInningsCard(match.innings === 2 ? innings2Balls : innings1Balls),
    [innings1Balls, innings2Balls, match.innings],
  );
  const activeCardInnings =
    cardInnings !== null && (cardInnings === 1 ? innings1Balls.length > 0 : innings2Balls.length > 0)
      ? cardInnings
      : match.innings;
  const displayedCard = useMemo(
    () => computeInningsCard(activeCardInnings === 2 ? innings2Balls : innings1Balls),
    [activeCardInnings, innings1Balls, innings2Balls],
  );

  const strikerStats = currentInningsCard.batters.find((b) => b.name === match.striker) ?? null;
  const nonStrikerStats = currentInningsCard.batters.find((b) => b.name === match.nonStriker) ?? null;
  const bowlerStats = currentInningsCard.bowlers.find((b) => b.name === match.bowler) ?? null;

  const selectedBall = useMemo(
    () => (selectedSeq !== null ? recent.find((b) => b.seq === selectedSeq) ?? null : null),
    [recent, selectedSeq],
  );

  const inningsLabel = match.innings === 1 ? '1st innings' : '2nd innings';
  const overNow = Math.min(20, Math.floor(match.score.legalBalls / 6) + 1);
  const chasing = match.target !== null && match.runsNeeded !== null;

  const extrasBreakdown = [
    displayedCard.extras.wides > 0 ? `w ${displayedCard.extras.wides}` : null,
    displayedCard.extras.noBalls > 0 ? `nb ${displayedCard.extras.noBalls}` : null,
    displayedCard.extras.byes > 0 ? `b ${displayedCard.extras.byes}` : null,
    displayedCard.extras.legByes > 0 ? `lb ${displayedCard.extras.legByes}` : null,
  ]
    .filter(Boolean)
    .join(', ');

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

        {/* Recent balls (clickable for delivery details) */}
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">Recent balls</p>
            <span className="text-[10px] font-medium text-slate-400">tap any ball for details · newest right</span>
          </div>
          {recent.length === 0 ? (
            <p className="rounded-md border border-dashed border-line px-3 py-3 text-xs text-slate-500">
              Waiting for the first ball of this cycle…
            </p>
          ) : (
            <ol className="flex flex-wrap items-center gap-1.5" aria-label="Recent deliveries">
              {recent.map((ball, index) => {
                const badge = ballBadge(ball);
                const isSelected = selectedBall?.seq === ball.seq;
                return (
                  <li key={ball.seq}>
                    <button
                      type="button"
                      onClick={() => setSelectedSeq((prev) => (prev === ball.seq ? null : ball.seq))}
                      aria-pressed={isSelected}
                      aria-label={`Over ${formatOverBall(ball)}: ${ballTitle(ball)}`}
                      title={`${ballTitle(ball)}${ball.commentary ? ` — ${ball.commentary}` : ''}`}
                      className={cn(
                        'grid h-8 w-8 cursor-pointer place-items-center rounded-full text-xs font-bold ring-1 tabular-nums transition-transform hover:scale-105 focus:outline-none focus:ring-2 focus:ring-brand sm:h-9 sm:w-9 sm:text-sm',
                        badge.className,
                        isSelected
                          ? 'scale-105 ring-2 ring-brand ring-offset-2'
                          : index === recent.length - 1 && 'ring-2 ring-ink/50 ring-offset-2',
                      )}
                    >
                      {badge.label}
                    </button>
                  </li>
                );
              })}
            </ol>
          )}

          {/* Selected ball detail card */}
          {selectedBall && (
            <div
              role="region"
              aria-label={`Ball details for over ${formatOverBall(selectedBall)}`}
              className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      'grid h-6 min-w-6 place-items-center rounded-full px-1.5 text-[11px] font-bold ring-1 tabular-nums',
                      ballBadge(selectedBall).className,
                    )}
                  >
                    {ballBadge(selectedBall).label}
                  </span>
                  <span className="font-mono font-bold text-ink">
                    Over {formatOverBall(selectedBall)}
                  </span>
                  <span className="font-mono text-[10.5px] text-slate-400">
                    seq #{selectedBall.seq}
                  </span>
                  <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-600 ring-1 ring-line">
                    Score {selectedBall.score.runs}/{selectedBall.score.wickets} ({selectedBall.score.overs} ov · RR {selectedBall.score.runRate.toFixed(2)})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedSeq(null)}
                  className="grid h-6 w-6 place-items-center rounded text-slate-400 hover:bg-slate-200 hover:text-ink"
                  aria-label="Close ball details"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-slate-700">
                <span>
                  <strong className="text-ink">{selectedBall.batter}</strong> vs{' '}
                  <strong className="text-ink">{selectedBall.bowler}</strong>
                </span>
                <span className="text-slate-500">
                  {selectedBall.batRuns} bat run{selectedBall.batRuns === 1 ? '' : 's'}
                  {selectedBall.extraRuns > 0 && selectedBall.extraType
                    ? ` + ${selectedBall.extraRuns} ${selectedBall.extraType}`
                    : ''}
                </span>
                {selectedBall.isWicket && (
                  <span className="rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-bold text-red-800">
                    WICKET · {selectedBall.dismissed ?? selectedBall.batter} ({selectedBall.wicketType ?? 'out'})
                  </span>
                )}
              </div>
              {selectedBall.commentary && (
                <p className="mt-1.5 flex items-start gap-1.5 leading-relaxed text-slate-600">
                  {selectedBall.commentarySource === 'ai' && (
                    <span className="mt-0.5 inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-emerald-800">
                      <Sparkles className="h-2.5 w-2.5" aria-hidden />
                      AI
                    </span>
                  )}
                  <span>{selectedBall.commentary}</span>
                </p>
              )}
            </div>
          )}
        </div>

        {/* At the crease (with live player runs, balls, SR & bowling figures) */}
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-3.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="font-semibold text-ink">
              {match.striker} <span className="text-emerald-600">*</span>
              {strikerStats && (
                <span className="ml-1.5 font-mono text-[11px] font-bold tabular-nums text-ink">
                  {strikerStats.runs}
                  <span className="font-normal text-slate-500">
                    {' '}({strikerStats.balls}b
                    {strikerStats.fours > 0 ? `, ${strikerStats.fours}×4` : ''}
                    {strikerStats.sixes > 0 ? `, ${strikerStats.sixes}×6` : ''}
                    )
                  </span>
                </span>
              )}
            </span>
            <span className="text-slate-600">
              {match.nonStriker}
              {nonStrikerStats && (
                <span className="ml-1.5 font-mono text-[11px] font-semibold tabular-nums text-slate-600">
                  {nonStrikerStats.runs}
                  <span className="font-normal text-slate-400"> ({nonStrikerStats.balls}b)</span>
                </span>
              )}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-slate-500">
            <span className="rounded-sm bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Bowling
            </span>
            <span className="font-semibold text-ink">{match.bowler}</span>
            {bowlerStats && (
              <span className="font-mono text-[11px] tabular-nums text-slate-600">
                {bowlerStats.wickets}/{bowlerStats.runs} ({formatBallsAsOvers(bowlerStats.legalBalls)} ov)
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowScorecard((v) => !v)}
            aria-expanded={showScorecard}
            className="ml-auto inline-flex items-center gap-1 rounded-md border border-line bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100"
          >
            <ClipboardList className="h-3.5 w-3.5 text-brand" aria-hidden />
            {showScorecard ? 'Hide Scorecard' : 'Full Scorecard'}
            {showScorecard ? (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" aria-hidden />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden />
            )}
          </button>
        </div>

        {match.lastWicket && (
          <p className="mt-2 truncate text-[11px] text-slate-400" title={match.lastWicket}>
            Last wicket: {match.lastWicket}
          </p>
        )}

        {/* Collapsible Full Scorecard (batting, extras, FoW, bowling) */}
        {showScorecard && (
          <div className="mt-4 overflow-hidden rounded-lg border border-line bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-slate-50 px-3.5 py-2">
              <div className="flex items-center gap-1" role="tablist" aria-label="Innings scorecard">
                {innings1Balls.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeCardInnings === 1}
                    onClick={() => setCardInnings(1)}
                    className={cn(
                      'rounded px-2.5 py-1 text-[11px] font-bold transition-colors',
                      activeCardInnings === 1
                        ? 'bg-brand text-white'
                        : 'text-slate-600 hover:bg-slate-200',
                    )}
                  >
                    {teamCode(match.teams.a)} 1st Inn
                  </button>
                )}
                {innings2Balls.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeCardInnings === 2}
                    onClick={() => setCardInnings(2)}
                    className={cn(
                      'rounded px-2.5 py-1 text-[11px] font-bold transition-colors',
                      activeCardInnings === 2
                        ? 'bg-brand text-white'
                        : 'text-slate-600 hover:bg-slate-200',
                    )}
                  >
                    {teamCode(match.teams.b)} 2nd Inn
                  </button>
                )}
              </div>
              <span className="text-[10.5px] font-medium text-slate-400">
                Computed from {displayedCard.ballCount} stored ball{displayedCard.ballCount === 1 ? '' : 's'}
              </span>
            </div>

            {displayedCard.ballCount === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-slate-500">
                No deliveries recorded for this innings yet.
              </p>
            ) : (
              <>
                {/* Batting Table */}
                <div className="kb-scroll overflow-x-auto">
                  <table className="w-full min-w-[460px] border-collapse text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-line text-[10px] uppercase tracking-wider text-slate-400">
                        <th scope="col" className="px-3.5 py-2 font-bold">Batting</th>
                        <th scope="col" className="px-2 py-2 text-right font-bold">R</th>
                        <th scope="col" className="px-2 py-2 text-right font-bold">B</th>
                        <th scope="col" className="px-2 py-2 text-right font-bold">4s</th>
                        <th scope="col" className="px-2 py-2 text-right font-bold">6s</th>
                        <th scope="col" className="px-3.5 py-2 text-right font-bold">SR</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedCard.batters.map((bat) => {
                        const isBattingNow =
                          activeCardInnings === match.innings &&
                          (bat.name === match.striker || bat.name === match.nonStriker) &&
                          !bat.dismissal;
                        const sr = bat.balls > 0 ? ((bat.runs / bat.balls) * 100).toFixed(1) : '0.0';
                        return (
                          <tr key={bat.name} className="border-b border-slate-100 last:border-0">
                            <td className="px-3.5 py-2">
                              <p className={cn('font-semibold', isBattingNow ? 'text-ink' : 'text-slate-700')}>
                                {bat.name}
                                {activeCardInnings === match.innings && bat.name === match.striker && (
                                  <span className="ml-0.5 text-emerald-600">*</span>
                                )}
                              </p>
                              <p className="text-[10.5px] text-slate-400">
                                {bat.dismissal ?? 'not out'}
                              </p>
                            </td>
                            <td className="px-2 py-2 text-right font-mono font-bold tabular-nums text-ink">{bat.runs}</td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">{bat.balls}</td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">{bat.fours}</td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">{bat.sixes}</td>
                            <td className="px-3.5 py-2 text-right font-mono tabular-nums text-slate-600">{sr}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Extras + Fall of wickets */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-slate-50/60 px-3.5 py-2 text-[11px] text-slate-600">
                  <span>
                    <strong className="text-ink">Extras:</strong> {displayedCard.extras.total}
                    {extrasBreakdown ? <span className="text-slate-400"> ({extrasBreakdown})</span> : null}
                  </span>
                  {displayedCard.fow.length > 0 && (
                    <span className="truncate text-[10.5px] text-slate-500" title={displayedCard.fow.map((f) => f.label).join(' · ')}>
                      <strong className="text-slate-700">FoW:</strong>{' '}
                      {displayedCard.fow.map((f) => f.label).join(', ')}
                    </span>
                  )}
                </div>

                {/* Bowling Table */}
                <div className="border-t border-line">
                  <div className="kb-scroll overflow-x-auto">
                    <table className="w-full min-w-[460px] border-collapse text-left text-[12px]">
                      <thead>
                        <tr className="border-b border-line bg-slate-50/60 text-[10px] uppercase tracking-wider text-slate-400">
                          <th scope="col" className="px-3.5 py-2 font-bold">Bowling</th>
                          <th scope="col" className="px-2 py-2 text-right font-bold">O</th>
                          <th scope="col" className="px-2 py-2 text-right font-bold">R</th>
                          <th scope="col" className="px-2 py-2 text-right font-bold">W</th>
                          <th scope="col" className="px-3.5 py-2 text-right font-bold">Econ</th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayedCard.bowlers.map((bowl) => {
                          const oversFloat = bowl.legalBalls / 6;
                          const econ = oversFloat > 0 ? (bowl.runs / oversFloat).toFixed(2) : '0.00';
                          return (
                            <tr key={bowl.name} className="border-b border-slate-100 last:border-0">
                              <td className="px-3.5 py-2 font-semibold text-slate-700">
                                {bowl.name}
                                {activeCardInnings === match.innings && bowl.name === match.bowler && (
                                  <span className="ml-1.5 rounded bg-brand-soft px-1 py-0.5 text-[9.5px] font-bold uppercase text-brand">
                                    Bowling
                                  </span>
                                )}
                              </td>
                              <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">
                                {formatBallsAsOvers(bowl.legalBalls)}
                              </td>
                              <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">{bowl.runs}</td>
                              <td className="px-2 py-2 text-right font-mono font-bold tabular-nums text-ink">{bowl.wickets}</td>
                              <td className="px-3.5 py-2 text-right font-mono tabular-nums text-slate-600">{econ}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
