'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, Award, CheckCircle2, Clock3, Loader2, Lock, Sparkles, Target } from 'lucide-react';
import { ApiClientError, placePrediction } from '@/lib/api';
import type { AuthState, Bucket, MatchSummary, MyPrediction, PredictionResultEvent } from '@/lib/types';
import { bucketMeta, cn } from '@/lib/format';

interface PredictionPanelProps {
  match: MatchSummary;
  auth: AuthState | null;
  myPredictions: MyPrediction[];
  lastResult: PredictionResultEvent | null;
  onNeedAuth: () => void;
  onPredictionCreated: (prediction: MyPrediction) => void;
  onLockedRefresh: () => void;
  onRefreshMine: () => void;
  onResultDismiss: () => void;
}

const BUCKET_ORDER: Bucket[] = ['0-5', '6-10', '11+'];

export function PredictionPanel({
  match,
  auth,
  myPredictions,
  lastResult,
  onNeedAuth,
  onPredictionCreated,
  onLockedRefresh,
  onRefreshMine,
  onResultDismiss,
}: PredictionPanelProps) {
  const { prediction } = match;
  const [submitting, setSubmitting] = useState<Bucket | null>(null);
  const [error, setError] = useState<string | null>(null);
  const windowKey = `${prediction.cycle}:${prediction.innings}:${prediction.over}:${prediction.open}`;

  useEffect(() => {
    setError(null);
    setSubmitting(null);
  }, [windowKey]);

  useEffect(() => {
    if (!lastResult) return;
    const timer = setTimeout(() => onResultDismiss(), 9000);
    return () => clearTimeout(timer);
  }, [lastResult, onResultDismiss]);

  const activePrediction =
    auth && prediction.open && prediction.innings !== null && prediction.over !== null
      ? myPredictions.find(
          (item) =>
            item.cycle === prediction.cycle &&
            item.innings === prediction.innings &&
            item.over === prediction.over,
        )
      : undefined;

  const myResult =
    auth && lastResult ? lastResult.results.find((entry) => entry.userId === auth.user.id) : undefined;

  async function handlePick(bucket: Bucket): Promise<void> {
    if (!auth) {
      onNeedAuth();
      return;
    }
    if (submitting || activePrediction) return;
    if (!prediction.open || prediction.innings === null || prediction.over === null) return;
    setSubmitting(bucket);
    setError(null);
    try {
      const res = await placePrediction(match.id, auth.token, {
        innings: prediction.innings,
        over: prediction.over,
        bucket,
      });
      onPredictionCreated({
        id: res.prediction.id,
        cycle: prediction.cycle,
        innings: res.prediction.innings,
        over: res.prediction.over,
        bucket: res.prediction.bucket,
        status: res.prediction.status,
        runs: null,
        points: null,
        createdAt: res.prediction.createdAt,
        scoredAt: null,
      });
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'PREDICTION_LOCKED') {
          setError('Too late — the over has already started. Predictions lock at the start of each over.');
          onLockedRefresh();
        } else if (err.code === 'ALREADY_PREDICTED') {
          setError('You already locked a prediction for this over.');
          onRefreshMine();
        } else if (err.status === 401) {
          setError('Your session has expired. Sign in again to keep predicting.');
          onNeedAuth();
        } else {
          setError(err.message);
        }
      } else {
        setError('Could not lock your prediction. Please try again.');
      }
    } finally {
      setSubmitting(null);
    }
  }

  const windowOpen = prediction.open && prediction.innings !== null && prediction.over !== null;
  const isUpcomingInnings = windowOpen && prediction.innings !== match.innings;

  return (
    <section
      id="predict"
      aria-label="Predict the next over"
      className="relative overflow-hidden rounded-3xl border border-white/10 bg-white/[0.03] p-4 shadow-xl sm:p-5"
    >
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-40 w-40 rounded-full bg-emerald-400/10 blur-3xl" />

      <div className="relative flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-400/15 text-emerald-300 ring-1 ring-emerald-300/25">
            <Target className="h-4.5 w-4.5" aria-hidden />
          </span>
          <div>
            <h2 className="text-sm font-bold tracking-tight text-white sm:text-base">Predict the over</h2>
            <p className="mt-0.5 text-xs text-slate-400">Call the runs bucket. Exact = 10 pts, adjacent = 3 pts.</p>
          </div>
        </div>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ring-1',
            windowOpen
              ? 'bg-emerald-400/10 text-emerald-300 ring-emerald-300/30'
              : 'bg-slate-500/10 text-slate-400 ring-white/10',
          )}
        >
          {windowOpen ? <Sparkles className="h-3 w-3" aria-hidden /> : <Lock className="h-3 w-3" aria-hidden />}
          {windowOpen ? 'Open' : 'Locked'}
        </span>
      </div>

      {/* Window target */}
      <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-black/20 px-3.5 py-2.5 ring-1 ring-white/5">
        {windowOpen ? (
          <>
            <p className="text-sm font-semibold text-white">
              Innings {prediction.innings} · Over {(prediction.over ?? 0) + 1}
            </p>
            <p className="text-[11px] text-slate-400">
              {isUpcomingInnings ? 'Opens as the second innings begins' : 'Locks when the over starts'}
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-semibold text-slate-300">Predictions locked</p>
            <p className="text-[11px] text-slate-500">Next window opens after this over</p>
          </>
        )}
      </div>

      {/* Result banner */}
      {lastResult && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            'mt-3 flex items-start gap-2.5 rounded-2xl px-3.5 py-3 text-xs ring-1',
            myResult && myResult.points > 0
              ? 'bg-emerald-400/10 text-emerald-100 ring-emerald-300/30'
              : 'bg-white/[0.04] text-slate-200 ring-white/10',
          )}
        >
          {myResult && myResult.points > 0 ? (
            <Award className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" aria-hidden />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />
          )}
          <div className="min-w-0">
            <p className="font-semibold">
              Over {lastResult.over + 1} finished with {lastResult.runs} run{lastResult.runs === 1 ? '' : 's'} ({lastResult.bucket})
            </p>
            {auth && myResult && (
              <p className="mt-0.5 text-[11px] opacity-90">
                Your pick {myResult.bucket}: {myResult.points > 0 ? `+${myResult.points} pts` : '+0 pts'}
                {myResult.points === 10 ? ' — exact hit!' : myResult.points === 3 ? ' — close enough!' : ''}
              </p>
            )}
            {auth && !myResult && (
              <p className="mt-0.5 text-[11px] opacity-80">You didn&apos;t have a pick in for that over.</p>
            )}
            {!auth && (
              <p className="mt-0.5 text-[11px] opacity-80">Sign in to predict overs and earn points.</p>
            )}
          </div>
        </div>
      )}

      {/* Buckets */}
      {windowOpen ? (
        <>
          <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-3" role="group" aria-label="Choose runs bucket">
            {BUCKET_ORDER.map((bucket) => {
              const meta = bucketMeta(bucket);
              const isMine = activePrediction?.bucket === bucket;
              const locked = Boolean(activePrediction) || submitting !== null;
              return (
                <button
                  key={bucket}
                  type="button"
                  onClick={() => void handlePick(bucket)}
                  disabled={locked}
                  aria-pressed={isMine}
                  className={cn(
                    'group relative flex flex-col items-center gap-1 rounded-2xl bg-gradient-to-b px-2 py-3.5 text-center ring-1 transition sm:py-4',
                    meta.accent,
                    meta.ring,
                    isMine && 'ring-2 ring-emerald-300 shadow-[0_0_30px_-8px_rgba(52,211,153,0.6)]',
                    locked && !isMine && 'opacity-40',
                    !locked && 'hover:-translate-y-0.5 active:translate-y-0',
                    'disabled:cursor-not-allowed',
                  )}
                >
                  <span className="text-xl font-black tracking-tight tabular-nums sm:text-2xl">
                    {submitting === bucket ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : meta.label}
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-wider opacity-70 sm:text-[11px]">
                    {meta.hint}
                  </span>
                  {isMine && (
                    <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-emerald-300/20 px-2 py-0.5 text-[10px] font-bold text-emerald-100">
                      <CheckCircle2 className="h-3 w-3" aria-hidden /> Locked
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {activePrediction ? (
            <div className="mt-3 flex items-start gap-2 rounded-2xl bg-emerald-400/[0.07] px-3.5 py-2.5 text-xs text-emerald-100 ring-1 ring-emerald-300/20">
              {activePrediction.status === 'scored' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" aria-hidden />
              ) : (
                <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" aria-hidden />
              )}
              <p>
                {activePrediction.status === 'scored' ? (
                  <>
                    Scored: over made <span className="font-bold">{activePrediction.runs}</span> runs →{' '}
                    <span className="font-bold">{activePrediction.points ?? 0} pts</span> for your {activePrediction.bucket} pick.
                  </>
                ) : (
                  <>
                    Locked in: <span className="font-bold">{activePrediction.bucket}</span> for innings{' '}
                    {activePrediction.innings}, over {activePrediction.over + 1}. Points land when the over ends.
                  </>
                )}
              </p>
            </div>
          ) : !auth ? (
            <button
              type="button"
              onClick={onNeedAuth}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-2xl bg-white/[0.06] px-4 py-2.5 text-xs font-semibold text-slate-200 ring-1 ring-white/10 transition hover:bg-white/10"
            >
              Sign in to lock your pick
              <span aria-hidden>→</span>
            </button>
          ) : (
            <p className="mt-3 text-center text-[11px] text-slate-500">
              One pick per fan per over — choose carefully, it locks immediately.
            </p>
          )}
        </>
      ) : (
        <p className="mt-4 rounded-2xl border border-dashed border-white/10 px-3.5 py-3 text-xs text-slate-500">
          The final over of the chase is in progress. A fresh prediction window opens as soon as the
          next over (or the new cycle) begins.
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-2xl bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 ring-1 ring-rose-400/30"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>{error}</p>
        </div>
      )}

      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
        <span><span className="font-semibold text-emerald-300">0-5</span> quiet over</span>
        <span><span className="font-semibold text-sky-300">6-10</span> steady</span>
        <span><span className="font-semibold text-amber-300">11+</span> big over</span>
        <span className="text-slate-600">0-5 ↔ 11+ = 0 pts</span>
      </p>
    </section>
  );
}
