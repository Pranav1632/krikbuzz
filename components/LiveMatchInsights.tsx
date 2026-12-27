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

/** Compact broadcast Win Probability bar for the match header card (instant overview). */
export function WinProbStrip({ analytics }: { analytics: LiveMatchAnalytics }) {
  const wp = analytics.winProbability;
  return (
    <div className="rounded-lg border border-line bg-paper/75 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[13px] font-bold text-ink">
          <TrendingUp className="h-4 w-4 text-turf" aria-hidden />
          Win Probability
        </span>
        <span className="rounded-full border border-turf/20 bg-turf-soft px-2.5 py-0.5 text-[11.5px] font-bold text-turf">
          {wp.confidence} edge
        </span>
      </div>
      <div className="mt-2.5 flex items-center justify-between font-display text-[15px] font-bold tabular-nums">
        <span className="text-brand">
          {wp.team1Short} {wp.team1Pct}%
        </span>
        <span className="text-turf">
          {wp.team2Pct}% {wp.team2Short}
        </span>
      </div>
      <div
        className="mt-1.5 flex h-3 w-full overflow-hidden rounded-full bg-slate-200"
        role="img"
        aria-label={`Win probability: ${wp.team1Name} ${wp.team1Pct} percent, ${wp.team2Name} ${wp.team2Pct} percent`}
      >
        <div
          className="h-full bg-brand transition-all duration-500"
          style={{ width: `${wp.team1Pct}%` }}
        />
        <div
          className="h-full bg-turf transition-all duration-500"
          style={{ width: `${wp.team2Pct}%` }}
        />
      </div>
      <p className="mt-2 text-[12.5px] leading-snug text-slate-600" title={wp.basis}>
        {wp.basis}
        {analytics.projectedScore
          ? ` · Proj. ${analytics.projectedScore.mid} (${analytics.projectedScore.low}–${analytics.projectedScore.high})`
          : ''}
      </p>
    </div>
  );
}

/** Responsive broadcast SVG score progression & projection graph with area fills, target label, and crisp tooltips. */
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
    const W = 680;
    const H = 270;
    const padL = 52;
    const padR = 54;
    const padT = 26;
    const padB = 42;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const safePoints: LiveProjectionPoint[] =
      points.length > 0
        ? points
        : [
            { over: 0, actual: 0, projectedLow: 0, projectedMid: 0, projectedHigh: 0, par: 0 },
            { over: 20, actual: null, projectedLow: 140, projectedMid: 164, projectedHigh: 188, par: 164 },
          ];

    const maxOver = Math.max(1, safePoints[safePoints.length - 1]?.over ?? 20);
    const maxVal = Math.max(
      40,
      target ?? 0,
      ...safePoints.flatMap((p) => [p.actual ?? 0, p.projectedHigh, p.par]),
    );
    const yMax = Math.ceil((maxVal * 1.12) / 20) * 20;

    const x = (over: number) => padL + (over / maxOver) * innerW;
    const y = (runs: number) => padT + innerH - (runs / yMax) * innerH;

    const actualPts = safePoints.filter((p) => p.actual !== null);
    const actualPath = actualPts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.over).toFixed(1)} ${y(p.actual!).toFixed(1)}`)
      .join(' ');

    const actualAreaPath =
      actualPts.length > 1
        ? `${actualPath} L ${x(actualPts[actualPts.length - 1].over).toFixed(1)} ${y(0).toFixed(1)} L ${x(actualPts[0].over).toFixed(1)} ${y(0).toFixed(1)} Z`
        : '';

    const lastActual = actualPts[actualPts.length - 1] ?? null;
    const projFuture = lastActual
      ? safePoints.filter((p) => p.over >= lastActual.over)
      : safePoints;

    const midPath = projFuture
      .map((p, i) => {
        const val = i === 0 && lastActual ? lastActual.actual! : p.projectedMid;
        return `${i === 0 ? 'M' : 'L'} ${x(p.over).toFixed(1)} ${y(val).toFixed(1)}`;
      })
      .join(' ');

    const parPath = safePoints
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.over).toFixed(1)} ${y(p.par).toFixed(1)}`)
      .join(' ');

    const bandTop = projFuture.map((p, i) => {
      const val = i === 0 && lastActual ? lastActual.actual! : p.projectedHigh;
      return `${x(p.over).toFixed(1)} ${y(val).toFixed(1)}`;
    });
    const bandBot = [...projFuture]
      .reverse()
      .map((p, i, arr) => {
        const val = i === arr.length - 1 && lastActual ? lastActual.actual! : p.projectedLow;
        return `${x(p.over).toFixed(1)} ${y(val).toFixed(1)}`;
      });
    const bandPath =
      projFuture.length > 1 ? `M ${bandTop.join(' L ')} L ${bandBot.join(' L ')} Z` : '';

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(yMax * t));
    const step = maxOver <= 20 ? 4 : maxOver <= 50 ? 10 : 15;
    const xTicks: number[] = [];
    for (let ov = 0; ov <= maxOver; ov += step) xTicks.push(ov);
    if (xTicks[xTicks.length - 1] !== maxOver) xTicks.push(maxOver);

    const endPt = safePoints[safePoints.length - 1];

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      maxOver,
      yMax,
      x,
      y,
      safePoints,
      actualPath,
      actualAreaPath,
      actualPts,
      lastActual,
      midPath,
      parPath,
      bandPath,
      yTicks,
      xTicks,
      endPt,
    };
  }, [points, target]);

  const activePoint = hoverIdx !== null ? chart.safePoints[hoverIdx] ?? null : null;

  return (
    <div className="kb-surface border-t-[3px] border-t-turf p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
            <Activity className="h-4 w-4 text-turf" aria-hidden />
            Score Progression &amp; Projection Graph
          </h3>
          <p className="mt-0.5 text-[13px] text-slate-600">
            Actual score vs {target ? `target ${target}` : `${formatLabel} par`} with projected low–high band.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3.5 text-[12px] font-semibold text-slate-700">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1 w-4 rounded-full bg-brand" aria-hidden />
            Actual
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-4 border-t-2 border-dashed border-turf" aria-hidden />
            Projected
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-4 border-t-2 border-dashed border-slate-400" aria-hidden />
            {target ? 'Target Pace' : 'Par'}
          </span>
        </div>
      </div>

      <div className="relative mt-4 w-full">
        <svg
          viewBox={`0 0 ${chart.W} ${chart.H}`}
          className="h-auto w-full select-none"
          role="img"
          aria-label="Score progression and projected runs line chart"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id="kb-actual-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#c81e24" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#c81e24" stopOpacity="0.01" />
            </linearGradient>
            <linearGradient id="kb-proj-band" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0f5c3e" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#0f5c3e" stopOpacity="0.06" />
            </linearGradient>
          </defs>

          {/* Gridlines + Y-axis labels */}
          {chart.yTicks.map((tick) => {
            const yy = chart.y(tick);
            return (
              <g key={tick}>
                <line
                  x1={chart.padL}
                  x2={chart.W - chart.padR}
                  y1={yy}
                  y2={yy}
                  stroke={tick === 0 ? '#94a3b8' : '#e2e8f0'}
                  strokeWidth={tick === 0 ? '1.3' : '1'}
                />
                <text
                  x={chart.padL - 10}
                  y={yy + 4}
                  textAnchor="end"
                  className="fill-slate-500 font-mono text-[11.5px]"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* Axis captions */}
          <text
            x={14}
            y={chart.padT + chart.innerH / 2}
            textAnchor="middle"
            transform={`rotate(-90 14 ${chart.padT + chart.innerH / 2})`}
            className="fill-slate-500 text-[11px] font-semibold"
          >
            Runs
          </text>
          <text
            x={chart.padL + chart.innerW / 2}
            y={chart.H - 6}
            textAnchor="middle"
            className="fill-slate-500 text-[11px] font-semibold"
          >
            Overs
          </text>

          {/* X-axis ticks */}
          {chart.xTicks.map((ov) => (
            <text
              key={ov}
              x={chart.x(ov)}
              y={chart.H - 22}
              textAnchor="middle"
              className="fill-slate-500 font-mono text-[11.5px]"
            >
              {ov}
            </text>
          ))}

          {/* Target horizontal line when chasing */}
          {target !== null && target > 0 && (
            <g>
              <line
                x1={chart.padL}
                x2={chart.W - chart.padR}
                y1={chart.y(target)}
                y2={chart.y(target)}
                stroke="#b45309"
                strokeWidth="1.5"
                strokeDasharray="5 4"
              />
              <rect
                x={chart.padL + 6}
                y={Math.max(2, chart.y(target) - 20)}
                width={78}
                height={17}
                rx={4}
                fill="#fef3c7"
                stroke="#f59e0b"
                strokeWidth="0.8"
              />
              <text
                x={chart.padL + 45}
                y={Math.max(14, chart.y(target) - 8)}
                textAnchor="middle"
                className="fill-amber-900 font-mono text-[10.5px] font-bold"
              >
                Target {target}
              </text>
            </g>
          )}

          {/* Shaded projection range */}
          {chart.bandPath && <path d={chart.bandPath} fill="url(#kb-proj-band)" />}

          {/* Par / target pace line */}
          {chart.parPath && (
            <path
              d={chart.parPath}
              fill="none"
              stroke="#94a3b8"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />
          )}

          {/* Soft gradient area under actual score */}
          {chart.actualAreaPath && <path d={chart.actualAreaPath} fill="url(#kb-actual-fill)" />}

          {/* Projected mid line */}
          {chart.midPath && (
            <path
              d={chart.midPath}
              fill="none"
              stroke="#0f5c3e"
              strokeWidth="2.4"
              strokeDasharray="6 4"
              strokeLinecap="round"
            />
          )}

          {/* Actual progression line */}
          {chart.actualPath && (
            <path
              d={chart.actualPath}
              fill="none"
              stroke="#c81e24"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* End-of-line projected label */}
          {chart.endPt && (
            <g>
              <circle
                cx={chart.x(chart.endPt.over)}
                cy={chart.y(chart.endPt.projectedMid)}
                r="4"
                fill="#0f5c3e"
                stroke="#ffffff"
                strokeWidth="1.8"
              />
              <text
                x={chart.x(chart.endPt.over) + 8}
                y={chart.y(chart.endPt.projectedMid) + 4}
                className="fill-turf font-mono text-[11.5px] font-bold"
              >
                {chart.endPt.projectedMid}
              </text>
            </g>
          )}

          {/* Latest actual dot with halo */}
          {chart.lastActual && (
            <g>
              <circle
                cx={chart.x(chart.lastActual.over)}
                cy={chart.y(chart.lastActual.actual!)}
                r="8"
                fill="rgba(200, 30, 36, 0.16)"
              />
              <circle
                cx={chart.x(chart.lastActual.over)}
                cy={chart.y(chart.lastActual.actual!)}
                r="4.5"
                fill="#c81e24"
                stroke="#ffffff"
                strokeWidth="2"
              />
            </g>
          )}

          {/* Active hover guide */}
          {activePoint && (
            <g>
              <line
                x1={chart.x(activePoint.over)}
                x2={chart.x(activePoint.over)}
                y1={chart.padT}
                y2={chart.H - chart.padB}
                stroke="#102019"
                strokeOpacity="0.35"
                strokeWidth="1.2"
                strokeDasharray="3 3"
              />
              <circle
                cx={chart.x(activePoint.over)}
                cy={chart.y(activePoint.actual ?? activePoint.projectedMid)}
                r="5.5"
                fill={activePoint.actual !== null ? '#c81e24' : '#0f5c3e'}
                stroke="#fff"
                strokeWidth="2"
              />
            </g>
          )}

          {/* Clamped hover hit strips */}
          {chart.safePoints.map((p, idx) => {
            const leftX =
              idx === 0
                ? chart.padL
                : (chart.x(chart.safePoints[idx - 1].over) + chart.x(p.over)) / 2;
            const rightX =
              idx === chart.safePoints.length - 1
                ? chart.W - chart.padR
                : (chart.x(p.over) + chart.x(chart.safePoints[idx + 1].over)) / 2;
            return (
              <rect
                key={p.over}
                x={leftX}
                y={chart.padT}
                width={Math.max(4, rightX - leftX)}
                height={chart.innerH}
                fill="transparent"
                className="cursor-crosshair"
                onMouseEnter={() => setHoverIdx(idx)}
                onFocus={() => setHoverIdx(idx)}
                onClick={() => setHoverIdx(idx)}
              />
            );
          })}
        </svg>

        {activePoint ? (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-line bg-paper px-3.5 py-2 font-mono text-[12.5px] tabular-nums text-ink">
            <span className="font-bold">Over {activePoint.over}</span>
            {activePoint.actual !== null && (
              <span className="font-semibold text-brand">Actual: {activePoint.actual}</span>
            )}
            <span className="font-semibold text-turf">
              Projected: {activePoint.projectedMid} ({activePoint.projectedLow}–{activePoint.projectedHigh})
            </span>
            <span className="text-slate-600">Par: {activePoint.par}</span>
          </div>
        ) : (
          <p className="mt-2.5 text-[12.5px] text-slate-500">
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
  const parPct = Math.min(100, Math.round((analytics.parRate / maxRuns) * 100));

  return (
    <div className="kb-surface p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-display text-[16.5px] font-bold text-ink">
          <BarChart3 className="h-4 w-4 text-turf" aria-hidden />
          Recent Overs Momentum
        </h3>
        <span className="rounded-full bg-paper px-2.5 py-0.5 text-[12px] font-semibold text-slate-600">
          {bars.length > 0 ? `Last ${bars.length} ov` : 'Awaiting overs'}
        </span>
      </div>

      {bars.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line bg-paper px-4 py-8 text-center text-[13.5px] text-slate-500">
          Over-by-over bars appear once completed overs are published in commentary.
        </p>
      ) : (
        <div className="relative mt-5 flex h-40 items-end gap-2 sm:gap-2.5">
          {/* Par reference line */}
          <div
            className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-slate-400/70"
            style={{ bottom: `calc(${parPct * 0.7}px + 28px)` }}
            aria-hidden
          />
          {bars.map((bar) => {
            const pct = Math.max(10, Math.round((bar.runs / maxRuns) * 100));
            const color = bar.hasWicket
              ? 'bg-brand'
              : bar.bucket === '11+'
                ? 'bg-turf'
                : bar.bucket === '6-10'
                  ? 'bg-amber-500'
                  : 'bg-slate-400';
            return (
              <div
                key={bar.over}
                className="flex flex-1 flex-col items-center justify-end gap-1.5"
                title={`Over ${bar.over}: ${bar.runs} runs (${bar.bucket})${bar.hasWicket ? ' · Wicket' : ''}`}
              >
                <span className="font-mono text-[12px] font-bold tabular-nums text-ink">
                  {bar.runs}
                  {bar.hasWicket && (
                    <span className="ml-0.5 text-brand" aria-label="wicket">
                      W
                    </span>
                  )}
                </span>
                <div className="flex h-24 w-full items-end">
                  <div
                    className={cn('w-full rounded-t-md transition-all', color)}
                    style={{ height: `${pct}%` }}
                  />
                </div>
                <span className="font-mono text-[11.5px] font-medium text-slate-500">
                  {bar.over}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-3.5 flex flex-wrap items-center gap-4 border-t border-line pt-3 text-[12px] font-medium text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-slate-400" aria-hidden /> 0–5
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" aria-hidden /> 6–10
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-turf" aria-hidden /> 11+
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-brand" aria-hidden /> Wicket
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
    <div className="kb-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-display text-[16.5px] font-bold text-ink">
          <Target className="h-4 w-4 text-brand" aria-hidden />
          {pred.nextOver ? `Over ${pred.nextOver} Prediction` : 'Over Runs Model'}
        </h3>
        <span className="rounded-full border border-turf/25 bg-turf-soft px-2.5 py-0.5 text-[11.5px] font-bold text-turf">
          Model pick: {pred.recommended}
        </span>
      </div>

      <div className="mt-4 space-y-3">
        {pred.probabilities.map((item) => {
          const isBest = item.bucket === pred.recommended;
          const isPicked = myPick === item.bucket;
          return (
            <div key={item.bucket}>
              <div className="flex items-center justify-between text-[13.5px]">
                <span className="font-semibold text-ink">
                  {item.bucket} runs
                  {isBest && (
                    <span className="ml-2 text-[11.5px] font-bold text-turf">
                      Best
                    </span>
                  )}
                  {isPicked && (
                    <span className="ml-2 inline-flex items-center gap-1 text-[11.5px] font-bold text-brand">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                      Your pick
                    </span>
                  )}
                </span>
                <span className="font-mono font-bold tabular-nums text-ink">{item.pct}%</span>
              </div>
              <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-500',
                    isBest ? 'bg-turf' : 'bg-slate-400',
                  )}
                  style={{ width: `${item.pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {pred.nextOver && (
        <div className="mt-4 border-t border-line pt-3.5">
          <p className="text-[12.5px] font-semibold text-slate-600">Lock your call for Over {pred.nextOver}:</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {BUCKETS.map((bucket) => (
              <button
                key={bucket}
                type="button"
                onClick={() => handlePick(bucket)}
                className={cn(
                  'rounded-lg border px-2 py-2 text-[13.5px] font-bold transition-colors',
                  myPick === bucket
                    ? 'border-brand bg-brand text-white'
                    : 'border-line bg-white text-ink hover:border-turf/40 hover:bg-turf-soft',
                )}
              >
                {bucket}
              </button>
            ))}
          </div>
        </div>
      )}

      <p className="mt-3 text-[12px] leading-relaxed text-slate-500">{pred.rationale}</p>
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
      <div className="kb-surface p-8 text-center">
        <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-turf" aria-hidden />
        <p className="mt-3 font-display text-[16px] font-bold text-ink">Building AI summary &amp; prediction graphs…</p>
        <p className="mt-1 text-[13.5px] text-slate-600">
          Deep AI match briefings can take 10–30 s on reasoning models.
        </p>
      </div>
    );
  }

  const a = insights.analytics;

  return (
    <div className="space-y-5">
      <section className="kb-surface border-t-[3px] border-t-brand p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-2 font-display text-[18px] font-bold text-ink">
                <Sparkles className="h-4 w-4 text-brand" aria-hidden />
                AI Match Summary
              </h2>
              <span
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-[11.5px] font-bold',
                  insights.source === 'ai'
                    ? 'border-turf/25 bg-turf-soft text-turf'
                    : 'border-line bg-paper text-slate-600',
                )}
              >
                {insights.source === 'ai' ? 'AI Verified' : 'Grounded Brief'}
              </span>
            </div>
            <p className="mt-1 text-[12.5px] text-slate-500">
              Every stat verified against live scorecard data — no invented numbers.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefreshAi}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-[12.5px] font-semibold text-ink transition-colors hover:border-turf/40 hover:text-turf disabled:opacity-60"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} aria-hidden />
            {loading ? 'Generating…' : 'Refresh AI'}
          </button>
        </div>

        <p className="mt-3.5 text-[15px] leading-relaxed text-ink/85">{insights.summary}</p>

        <ul className="mt-4 grid gap-2.5 sm:grid-cols-3">
          {insights.highlights.map((item, idx) => (
            <li
              key={`${idx}-${item}`}
              className="rounded-lg border border-line bg-paper/75 px-3.5 py-2.5 text-[13px] leading-snug text-ink/85"
            >
              {item}
            </li>
          ))}
        </ul>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-[13.5px] text-amber-950">
          <span>
            <strong className="font-bold">Tactical Outlook:</strong> {insights.tacticalNote}
          </span>
          {a.projectedScore && (
            <span className="shrink-0 font-mono font-bold tabular-nums text-amber-950">
              Proj. {a.projectedScore.mid} ({a.projectedScore.low}–{a.projectedScore.high})
            </span>
          )}
        </div>
      </section>

      <div className="kb-surface p-4 sm:p-5">
        <WinProbStrip analytics={a} />
      </div>

      <ScoreProjectionChart
        points={a.projection}
        target={match.miniscore?.target ?? null}
        formatLabel={a.formatLabel}
      />

      <div className="grid gap-5 md:grid-cols-2">
        <RecentOversChart analytics={a} />
        <NextOverPredictorCard matchId={match.id} analytics={a} />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="kb-surface p-4">
          <p className="text-[12px] font-semibold text-slate-500">Top Batter</p>
          <p className="mt-1 font-display text-[17px] font-bold text-ink">{a.topBatter ? a.topBatter.name : '—'}</p>
          <p className="mt-0.5 font-mono text-[13px] tabular-nums text-slate-600">
            {a.topBatter
              ? `${a.topBatter.runs} (${a.topBatter.balls}b · SR ${a.topBatter.strikeRate})`
              : 'Awaiting batting card'}
          </p>
        </div>
        <div className="kb-surface p-4">
          <p className="text-[12px] font-semibold text-slate-500">Best Bowler</p>
          <p className="mt-1 font-display text-[17px] font-bold text-ink">{a.topBowler ? a.topBowler.name : '—'}</p>
          <p className="mt-0.5 font-mono text-[13px] tabular-nums text-slate-600">
            {a.topBowler
              ? `${a.topBowler.wickets}/${a.topBowler.runs} (${a.topBowler.overs} · Econ ${a.topBowler.economy})`
              : 'Awaiting bowling card'}
          </p>
        </div>
        <div className="kb-surface p-4">
          <p className="text-[12px] font-semibold text-slate-500">Boundaries</p>
          <p className="mt-1 font-mono text-[16px] font-bold tabular-nums text-ink">
            {a.totalBoundaries.fours} × 4s · {a.totalBoundaries.sixes} × 6s
          </p>
          <p className="mt-0.5 text-[13px] text-slate-600">
            Format: {a.formatLabel} · Par RR {a.parRate}
          </p>
        </div>
      </div>
    </div>
  );
}
