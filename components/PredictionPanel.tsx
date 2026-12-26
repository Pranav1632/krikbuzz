'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, Award, CheckCircle2, Clock3, Loader2, Lock, Target } from 'lucide-react';
import { ApiClientError, placePrediction } from '@/lib/api';
import type { AuthState, Bucket, MatchSummary, MyPrediction, PredictionResultEvent } from '@/lib/types';
import { bucketMeta, cn } from '@/lib/format';

interface PredictionPanelProps {
  match: MatchSummary;
  auth: AuthState | null;
  myPredictions: MyPrediction[];
  lastResult: PredictionResultEvent | null;
  offline?: boolean;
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
  offline = false,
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
    if (offline) return;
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
    <section id="predict" aria-label="Predict the next over" className="rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-red-50 text-brand ring-1 ring-red-100">
            <Target className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-ink">Predict the over</h2>
            <p className="mt-0.5 text-xs text-slate-500">Call the runs bucket. Exact = 10 pts, adjacent = 3 pts.</p>
          </div>
        </div>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider',
            windowOpen
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
              : 'border-line bg-slate-50 text-slate-500',
          )}
        >
          {windowOpen ? <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden /> : <Lock className="h-3 w-3" aria-hidden />}
          {windowOpen ? 'Open' : 'Locked'}
        </span>
      </div>

      {/* Window target */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-slate-50 px-3.5 py-2.5">
        {windowOpen ? (
          <>
            <p className="text-sm font-semibold text-ink">
              Innings {prediction.innings} · Over {(prediction.over ?? 0) + 1}
            </p>
            <p className="text-[11px] text-slate-500">
              {isUpcomingInnings ? 'Opens as the second innings begins' : 'Locks when the over starts'}
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-semibold text-slate-600">Predictions locked</p>
            <p className="text-[11px] text-slate-400">Next window opens after this over</p>
          </>
        )}
      </div>

      {/* Result banner */}
      {lastResult && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            'mt-3 flex items-start gap-2.5 rounded-md border px-3.5 py-3 text-xs',
            myResult && myResult.points > 0
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-line bg-slate-50 text-slate-700',
          )}
        >
          {myResult && myResult.points > 0 ? (
            <Award className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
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
          <div className="mt-3 grid grid-cols-3 gap-2 sm:gap-3" role="group" aria-label="Choose runs bucket">
            {BUCKET_ORDER.map((bucket) => {
              const meta = bucketMeta(bucket);
              const isMine = activePrediction?.bucket === bucket;
              const locked = offline || Boolean(activePrediction) || submitting !== null;
              return (
                <button
                  key={bucket}
                  type="button"
                  onClick={() => void handlePick(bucket)}
                  disabled={locked}
                  aria-pressed={isMine}
                  className={cn(
                    'relative flex flex-col items-center gap-1 rounded-md border px-2 py-3.5 text-center transition disabled:cursor-not-allowed sm:py-4',
                    isMine ? meta.selected : meta.idle,
                    locked && !isMine && 'opacity-40',
                  )}
                >
                  <span className="text-xl font-black tracking-tight tabular-nums sm:text-2xl">
                    {submitting === bucket ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : meta.label}
                  </span>
                  <span
                    className={cn(
                      'text-[10px] font-semibold uppercase tracking-wider sm:text-[11px]',
                      isMine ? 'text-white/85' : 'text-slate-500',
                    )}
                  >
                    {meta.hint}
                  </span>
                  {isMine && (
                    <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-bold text-white">
                      <CheckCircle2 className="h-3 w-3" aria-hidden /> Locked
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {activePrediction ? (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
              {activePrediction.status === 'scored' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
              ) : (
                <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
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
          ) : offline ? (
            <p className="mt-3 rounded-md border border-dashed border-amber-200 bg-amber-50 px-3.5 py-2.5 text-center text-xs text-amber-800">
              Offline — predictions are read-only until you reconnect.
            </p>
          ) : !auth ? (
            <button
              type="button"
              onClick={onNeedAuth}
              className="mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-md bg-brand px-4 text-xs font-semibold text-white transition-colors hover:bg-brand-dark"
            >
              Sign in to lock your pick
              <span aria-hidden="true">→</span>
            </button>
          ) : (
            <p className="mt-3 text-center text-[11px] text-slate-500">
              One pick per fan per over — choose carefully, it locks immediately.
            </p>
          )}
        </>
      ) : (
        <p className="mt-3 rounded-md border border-dashed border-line px-3.5 py-3 text-xs text-slate-500">
          The final over of the chase is in progress. A fresh prediction window opens as soon as the next
          over (or the new cycle) begins.
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>{error}</p>
        </div>
      )}

      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2.5 text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-sky-600" aria-hidden />
          <span className="font-semibold text-sky-700">0-5</span> quiet over
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden />
          <span className="font-semibold text-emerald-700">6-10</span> steady
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden />
          <span className="font-semibold text-amber-700">11+</span> big over
        </span>
        <span className="text-slate-400">0-5 ↔ 11+ = 0 pts</span>
      </p>
    </section>
  );
}
