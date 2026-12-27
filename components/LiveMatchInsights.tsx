'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  RefreshCw,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import type {
  LiveMatchAnalytics,
  LiveMatchDetail,
  LiveMatchInsightsResponse,
  LiveProjectionPoint,
} from '@/lib/portal-types';
import { cn } from '@/lib/format';

interface LiveMatchInsightsProps {
  match: LiveMatchDetail;
  insights: LiveMatchInsightsResponse | null;
  loading: boolean;
  onRefreshAi: () => void;
}

const BUCKETS = ['0-5', '6-10', '11+'] as const;
type Bucket = (typeof BUCKETS)[number];

/** Compact SVG Win Probability bar for the match header card (instant overview). */
export function WinProbStrip({ analytics }: { analytics: LiveMatchAnalytics }) {
  const wp = analytics.winProbability;
  return (
    <div className="rounded-md border border-line bg-slate-50/80 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="flex items-center gap-1.5 font-bold uppercase tracking-[0.12em] text-slate-500">
          <TrendingUp className="h-3.5 w-3.5 text-brand" aria-hidden />
          Win Probability
        </span>
        <span className="rounded-full border border-line bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600">
          {wp.confidence} edge
        </span>
      </div>
      <div className="mt-2 flex items-center justify-between text-xs font-bold tabular-nums">
        <span className="text-brand">
          {wp.team1Short} {wp.team1Pct}%
        </span>
        <span className="text-slate-700">
          {wp.team2Pct}% {wp.team2Short}
        </span>
      </div>
      <div
        className="mt-1 flex h-2.5 w-full overflow-hidden rounded-full bg-slate-200"
        role="img"
        aria-label={`Win probability: ${wp.team1Name} ${wp.team1Pct} percent, ${wp.team2Name} ${wp.team2Pct} percent`}
      >
        <div
          className="h-full bg-brand transition-all duration-500"
          style={{ width: `${wp.team1Pct}%` }}
        />
        <div
          className="h-full bg-slate-700 transition-all duration-500"
          style={{ width: `${wp.team2Pct}%` }}
        />
      </div>
      <p className="mt-1.5 truncate text-[11px] text-slate-500" title={wp.basis}>
        {wp.basis}
        {analytics.projectedScore
          ? ` · Proj. ${analytics.projectedScore.mid} (${analytics.projectedScore.low}–${analytics.projectedScore.high})`
          : ''}
      </p>
    </div>
  );
}

/** Responsive SVG score progression & projection graph with shaded range + par/target line. */
function ScoreProjectionChart({
  points,
  target,
  formatLabel,
}: {
  points: LiveProjectionPoint[];
  target: number | null;
  formatLabel: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chart = useMemo(() => {
    const W = 620;
    const H = 220;
    const padL = 42;
    const padR = 18;
    const padT = 18;
    const padB = 30;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const maxOver = Math.max(1, points[points.length - 1]?.over ?? 20);
    const maxVal = Math.max(
      20,
      target ?? 0,
      ...points.flatMap((p) => [p.actual ?? 0, p.projectedHigh, p.par]),
    );
    const yMax = Math.ceil((maxVal * 1.08) / 20) * 20;

    const x = (over: number) => padL + (over / maxOver) * innerW;
    const y = (runs: number) => padT + innerH - (runs / yMax) * innerH;

    const actualPts = points.filter((p) => p.actual !== null);
    const actualPath = actualPts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.over).toFixed(1)} ${y(p.actual!).toFixed(1)}`)
      .join(' ');

    const midPath = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.over).toFixed(1)} ${y(p.projectedMid).toFixed(1)}`)
      .join(' ');

    const parPath = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.over).toFixed(1)} ${y(p.par).toFixed(1)}`)
      .join(' ');

    const bandTop = points.map((p) => `${x(p.over).toFixed(1)} ${y(p.projectedHigh).toFixed(1)}`);
    const bandBot = [...points]
      .reverse()
      .map((p) => `${x(p.over).toFixed(1)} ${y(p.projectedLow).toFixed(1)}`);
    const bandPath =
      points.length > 1 ? `M ${bandTop.join(' L ')} L ${bandBot.join(' L ')} Z` : '';

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(yMax * t));
    const step = maxOver <= 20 ? 4 : maxOver <= 50 ? 10 : 15;
    const xTicks: number[] = [];
    for (let ov = 0; ov <= maxOver; ov += step) xTicks.push(ov);
    if (xTicks[xTicks.length - 1] !== maxOver) xTicks.push(maxOver);

    return { W, H, padL, padR, padT, padB, innerW, innerH, maxOver, yMax, x, y, actualPath, actualPts, midPath, parPath, bandPath, yTicks, xTicks };
  }, [points, target]);

  const activePoint = hoverIdx !== null ? points[hoverIdx] ?? null : null;

  return (
    <div className="rounded-lg border border-line bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink">
            <Activity className="h-4 w-4 text-brand" aria-hidden />
            Score Progression &amp; Projection Graph
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Actual score vs {target ? `target ${target}` : `${formatLabel} par`} with projected low–high band.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[10.5px] font-semibold text-slate-600">
          <span className="inline-flex items-center gap-1">
            <span className="h-0.5 w-3.5 rounded bg-brand" aria-hidden />
            Actual
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-0.5 w-3.5 border-t-2 border-dashed border-emerald-600" aria-hidden />
            Projected
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-0.5 w-3.5 border-t-2 border-dashed border-slate-400" aria-hidden />
            {target ? 'Target Pace' : 'Par'}
          </span>
        </div>
      </div>

      <div className="relative mt-3 w-full">
        <svg
          viewBox={`0 0 ${chart.W} ${chart.H}`}
          className="h-auto w-full select-none overflow-visible"
          role="img"
          aria-label="Score progression and projected runs line chart"
          onMouseLeave={() => setHoverIdx(null)}
        >
          {chart.yTicks.map((tick) => {
            const yy = chart.y(tick);
            return (
              <g key={tick}>
                <line
                  x1={chart.padL}
                  x2={chart.W - chart.padR}
                  y1={yy}
                  y2={yy}
                  stroke="#e2e8f0"
                  strokeWidth="1"
                />
                <text
                  x={chart.padL - 7}
                  y={yy + 3.5}
                  textAnchor="end"
                  className="fill-slate-400 font-mono text-[10px]"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {chart.xTicks.map((ov) => (
            <text
              key={ov}
              x={chart.x(ov)}
              y={chart.H - 8}
              textAnchor="middle"
              className="fill-slate-400 font-mono text-[10px]"
            >
              {ov}
            </text>
          ))}

          {target !== null && target > 0 && (
            <line
              x1={chart.padL}
              x2={chart.W - chart.padR}
              y1={chart.y(target)}
              y2={chart.y(target)}
              stroke="#d97706"
              strokeWidth="1.2"
              strokeDasharray="4 4"
            />
          )}

          {chart.bandPath && <path d={chart.bandPath} fill="rgba(16, 185, 129, 0.13)" />}

          {chart.parPath && (
            <path
              d={chart.parPath}
              fill="none"
              stroke="#94a3b8"
              strokeWidth="1.4"
              strokeDasharray="4 4"
            />
          )}

          {chart.midPath && (
            <path
              d={chart.midPath}
              fill="none"
              stroke="#059669"
              strokeWidth="2"
              strokeDasharray="5 3"
            />
          )}

          {chart.actualPath && (
            <path
              d={chart.actualPath}
              fill="none"
              stroke="#cb202d"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {chart.actualPts.length > 0 && (
            <circle
              cx={chart.x(chart.actualPts[chart.actualPts.length - 1].over)}
              cy={chart.y(chart.actualPts[chart.actualPts.length - 1].actual!)}
              r="4.5"
              fill="#cb202d"
              stroke="#ffffff"
              strokeWidth="2"
            />
          )}

          {activePoint && (
            <>
              <line
                x1={chart.x(activePoint.over)}
                x2={chart.x(activePoint.over)}
                y1={chart.padT}
                y2={chart.H - chart.padB}
                stroke="#64748b"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <circle
                cx={chart.x(activePoint.over)}
                cy={chart.y(activePoint.actual ?? activePoint.projectedMid)}
                r="4"
                fill={activePoint.actual !== null ? '#cb202d' : '#059669'}
                stroke="#fff"
                strokeWidth="1.5"
              />
            </>
          )}

          {points.map((p, idx) => (
            <rect
              key={p.over}
              x={chart.x(p.over) - chart.innerW / Math.max(2, points.length * 2)}
              y={chart.padT}
              width={chart.innerW / Math.max(1, points.length)}
              height={chart.innerH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(idx)}
              onFocus={() => setHoverIdx(idx)}
              onClick={() => setHoverIdx(idx)}
            />
          ))}
        </svg>

        {activePoint ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-line bg-slate-50 px-3 py-1.5 text-[11px] font-mono tabular-nums text-slate-700">
            <span className="font-bold text-ink">Over {activePoint.over}</span>
            {activePoint.actual !== null && (
              <span className="text-brand">Actual: {activePoint.actual}</span>
            )}
            <span className="text-emerald-700">
              Projected: {activePoint.projectedMid} ({activePoint.projectedLow}–{activePoint.projectedHigh})
            </span>
            <span className="text-slate-500">Par: {activePoint.par}</span>
          </div>
        ) : (
          <p className="mt-2 text-[11px] text-slate-400">
            Hover or tap any over on the graph to inspect actual vs projected runs.
          </p>
        )}
      </div>
    </div>
  );
}

/** Recent overs run-rate bar chart aligned with prediction buckets (0-5 / 6-10 / 11+). */
function RecentOversChart({ analytics }: { analytics: LiveMatchAnalytics }) {
  const bars = analytics.recentOvers;
  const maxRuns = Math.max(12, ...bars.map((b) => b.runs));

  return (
    <div className="rounded-lg border border-line bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink">
          <BarChart3 className="h-4 w-4 text-brand" aria-hidden />
          Recent Overs Momentum
        </h3>
        <span className="text-[10.5px] font-medium text-slate-400">
          {bars.length > 0 ? `Last ${bars.length} ov` : 'Awaiting overs'}
        </span>
      </div>

      {bars.length === 0 ? (
        <p className="mt-4 rounded-md border border-dashed border-line bg-slate-50 px-3 py-6 text-center text-xs text-slate-500">
          Over-by-over bars appear once completed overs are published in commentary.
        </p>
      ) : (
        <div className="mt-4 flex h-32 items-end gap-1.5 sm:gap-2">
          {bars.map((bar) => {
            const pct = Math.max(8, Math.round((bar.runs / maxRuns) * 100));
            const color =
              bar.bucket === '11+'
                ? 'bg-emerald-500'
                : bar.bucket === '6-10'
                  ? 'bg-amber-400'
                  : 'bg-slate-400';
            return (
              <div
                key={bar.over}
                className="flex flex-1 flex-col items-center justify-end gap-1"
                title={`Over ${bar.over}: ${bar.runs} runs (${bar.bucket})${bar.hasWicket ? ' · Wicket' : ''}`}
              >
                <span className="font-mono text-[10px] font-bold tabular-nums text-ink">
                  {bar.runs}
                  {bar.hasWicket && (
                    <span className="ml-0.5 text-red-600" aria-label="wicket">
                      W
                    </span>
                  )}
                </span>
                <div className="flex h-20 w-full items-end">
                  <div className={cn('w-full rounded-t transition-all', color)} style={{ height: `${pct}%` }} />
                </div>
                <span className="font-mono text-[9.5px] text-slate-400">{bar.over}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-2.5 text-[10.5px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm bg-slate-400" aria-hidden /> 0–5
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm bg-amber-400" aria-hidden /> 6–10
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm bg-emerald-500" aria-hidden /> 11+
        </span>
      </div>
    </div>
  );
}

/** Next-over runs bucket probability card + local interactive fan pick. */
function NextOverPredictorCard({
  matchId,
  analytics,
}: {
  matchId: string;
  analytics: LiveMatchAnalytics;
}) {
  const pred = analytics.nextOverPrediction;
  const storageKey = pred.nextOver ? `kb-live-pick:${matchId}:${pred.nextOver}` : null;
  const [myPick, setMyPick] = useState<Bucket | null>(null);

  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === '0-5' || saved === '6-10' || saved === '11+') setMyPick(saved);
      else setMyPick(null);
    } catch {
      // ignore storage errors
    }
  }, [storageKey]);

  function handlePick(bucket: Bucket) {
    setMyPick(bucket);
    if (storageKey) {
      try {
        localStorage.setItem(storageKey, bucket);
      } catch {
        // ignore storage errors
      }
    }
  }

  return (
    <div className="rounded-lg border border-line bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink">
          <Target className="h-4 w-4 text-brand" aria-hidden />
          {pred.nextOver ? `Over ${pred.nextOver} Prediction` : 'Over Runs Model'}
        </h3>
        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
          Model pick: {pred.recommended}
        </span>
      </div>

      <div className="mt-3 space-y-2.5">
        {pred.probabilities.map((item) => {
          const isBest = item.bucket === pred.recommended;
          const isPicked = myPick === item.bucket;
          return (
            <div key={item.bucket}>
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-ink">
                  {item.bucket} runs
                  {isBest && (
                    <span className="ml-1.5 text-[10px] font-bold uppercase text-emerald-700">
                      Best
                    </span>
                  )}
                  {isPicked && (
                    <span className="ml-1.5 inline-flex items-center gap-0.5 text-[10px] font-bold text-brand">
                      <CheckCircle2 className="h-3 w-3" aria-hidden />
                      Your pick
                    </span>
                  )}
                </span>
                <span className="font-mono font-bold tabular-nums text-slate-700">{item.pct}%</span>
              </div>
              <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-500',
                    isBest ? 'bg-emerald-500' : 'bg-slate-400',
                  )}
                  style={{ width: `${item.pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {pred.nextOver && (
        <div className="mt-3.5 border-t border-line pt-3">
          <p className="text-[11px] font-semibold text-slate-600">Lock your call for Over {pred.nextOver}:</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {BUCKETS.map((bucket) => (
              <button
                key={bucket}
                type="button"
                onClick={() => handlePick(bucket)}
                className={cn(
                  'rounded-md border px-2 py-1.5 text-xs font-bold transition-colors',
                  myPick === bucket
                    ? 'border-brand bg-brand text-white'
                    : 'border-line bg-white text-slate-700 hover:border-slate-400',
                )}
              >
                {bucket}
              </button>
            ))}
          </div>
        </div>
      )}

      <p className="mt-2.5 text-[11px] text-slate-400">{pred.rationale}</p>
    </div>
  );
}

/** Full AI & Graphs tab for real live Cricbuzz matches. */
export function LiveMatchInsights({
  match,
  insights,
  loading,
  onRefreshAi,
}: LiveMatchInsightsProps) {
  if (!insights) {
    return (
      <div className="rounded-lg border border-line bg-white p-6 text-center shadow-sm">
        <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-slate-200 border-t-brand" aria-hidden />
        <p className="mt-3 text-sm font-semibold text-ink">Building AI summary &amp; prediction graphs…</p>
        <p className="mt-1 text-xs text-slate-500">
          Deep AI match briefings can take 10–30 s on reasoning models.
        </p>
      </div>
    );
  }

  const a = insights.analytics;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-1.5 text-[15px] font-bold text-ink">
                <Sparkles className="h-4 w-4 text-brand" aria-hidden />
                AI Match Summary
              </h2>
              <span
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide',
                  insights.source === 'ai'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-slate-100 text-slate-600',
                )}
              >
                {insights.source === 'ai' ? 'AI Verified' : 'Grounded Brief'}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Every stat verified against live scorecard data — no invented numbers.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefreshAi}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition-colors hover:border-slate-300 disabled:opacity-60"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} aria-hidden />
            {loading ? 'Generating…' : 'Refresh AI'}
          </button>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-slate-700">{insights.summary}</p>

        <ul className="mt-3.5 grid gap-2 sm:grid-cols-3">
          {insights.highlights.map((item, idx) => (
            <li
              key={`${idx}-${item}`}
              className="rounded-md border border-line bg-slate-50 px-3 py-2 text-xs leading-snug text-slate-700"
            >
              <span className="mr-1.5 font-mono text-[10px] font-bold text-brand">0{idx + 1}</span>
              {item}
            </li>
          ))}
        </ul>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
          <span>
            <strong className="font-bold">Tactical Outlook:</strong> {insights.tacticalNote}
          </span>
          {a.projectedScore && (
            <span className="shrink-0 font-mono font-bold tabular-nums text-amber-900">
              Proj. {a.projectedScore.mid} ({a.projectedScore.low}–{a.projectedScore.high})
            </span>
          )}
        </div>
      </section>

      <div className="rounded-lg border border-line bg-white p-4 shadow-sm">
        <WinProbStrip analytics={a} />
      </div>

      <ScoreProjectionChart
        points={a.projection}
        target={match.miniscore?.target ?? null}
        formatLabel={a.formatLabel}
      />

      <div className="grid gap-4 md:grid-cols-2">
        <RecentOversChart analytics={a} />
        <NextOverPredictorCard matchId={match.id} analytics={a} />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-line bg-white p-3.5 shadow-sm">
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Top Batter</p>
          <p className="mt-1 text-sm font-bold text-ink">{a.topBatter ? a.topBatter.name : '—'}</p>
          <p className="mt-0.5 font-mono text-xs tabular-nums text-slate-600">
            {a.topBatter
              ? `${a.topBatter.runs} (${a.topBatter.balls}b · SR ${a.topBatter.strikeRate})`
              : 'Awaiting batting card'}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-white p-3.5 shadow-sm">
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Best Bowler</p>
          <p className="mt-1 text-sm font-bold text-ink">{a.topBowler ? a.topBowler.name : '—'}</p>
          <p className="mt-0.5 font-mono text-xs tabular-nums text-slate-600">
            {a.topBowler
              ? `${a.topBowler.wickets}/${a.topBowler.runs} (${a.topBowler.overs} · Econ ${a.topBowler.economy})`
              : 'Awaiting bowling card'}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-white p-3.5 shadow-sm">
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Boundaries</p>
          <p className="mt-1 font-mono text-sm font-bold tabular-nums text-ink">
            {a.totalBoundaries.fours} × 4s · {a.totalBoundaries.sixes} × 6s
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Format: {a.formatLabel} · Par RR {a.parRate}
          </p>
        </div>
      </div>
    </div>
  );
}
