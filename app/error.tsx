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
    <div className="flex min-h-dvh items-center justify-center bg-paper px-4">
      <div className="w-full max-w-md rounded-lg border border-line bg-white p-6 text-center shadow-sm">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-md bg-red-50 text-red-600 ring-1 ring-red-100">
          <AlertTriangle className="h-5 w-5" aria-hidden />
        </div>
        <h1 className="mt-4 text-lg font-bold tracking-tight text-ink">Something went wrong at the crease</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
          Krikbuzz hit an unexpected error. Give it another go — the live feed reconnects automatically
          once the page is back.
        </p>
        <button
          type="button"
          onClick={reset}
          className="mt-5 inline-flex items-center gap-2 rounded-md bg-brand px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-dark"
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          Try again
        </button>
        {error.digest && <p className="mt-3 font-mono text-[10px] text-slate-400">ref: {error.digest}</p>}
      </div>
    </div>
  );
}
