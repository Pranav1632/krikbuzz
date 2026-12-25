'use client';

import { useEffect } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[app] route error boundary:', error);
  }, [error]);

  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <div className="w-full max-w-md rounded-3xl border border-white/10 bg-white/[0.03] p-6 text-center shadow-2xl">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-rose-500/15 text-rose-300 ring-1 ring-rose-400/30">
          <AlertTriangle className="h-5 w-5" aria-hidden />
        </div>
        <h1 className="mt-4 text-lg font-bold tracking-tight text-white">Something went wrong at the crease</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
          The match centre hit an unexpected error. Give it another go — the live feed reconnects
          automatically once the page is back.
        </p>
        <button
          type="button"
          onClick={reset}
          className="mt-5 inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-300 to-teal-300 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110"
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          Try again
        </button>
        {error.digest && (
          <p className="mt-3 font-mono text-[10px] text-slate-600">ref: {error.digest}</p>
        )}
      </div>
    </div>
  );
}
