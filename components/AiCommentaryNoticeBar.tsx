'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Sparkles, X } from 'lucide-react';

/**
 * Red notice strip at the header instructing invigilators / judges how to enable Live AI commentary
 * via /admin (using the placeholder username & password shown on the admin login form).
 */
export function AiCommentaryNoticeBar() {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  return (
    <div
      role="region"
      aria-label="How to enable AI commentary"
      className="bg-brand text-white"
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-1.5 text-[11.5px] leading-snug sm:px-6 sm:text-xs">
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-medium">
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            <strong className="font-bold">Enable AI Commentary:</strong> Login as{' '}
            <strong className="font-bold underline decoration-white/60 underline-offset-2">Admin</strong>{' '}
            using the username &amp; password shown as placeholders, then toggle{' '}
            <strong className="font-bold">Enable Live AI</strong>.
          </span>
          <Link
            href="/admin"
            className="ml-1 inline-flex shrink-0 items-center rounded bg-white/15 px-2 py-0.5 text-[11px] font-bold text-white ring-1 ring-white/30 transition-colors hover:bg-white/25"
          >
            Open Admin →
          </Link>
        </p>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss AI commentary notice"
          className="grid h-6 w-6 shrink-0 place-items-center rounded text-white/80 transition-colors hover:bg-white/15 hover:text-white"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
    </div>
  );
}
