'use client';

import { useEffect, useState } from 'react';
import { CloudOff, RefreshCw } from 'lucide-react';
import { formatSavedAgo, loadMatchSnapshot } from '@/lib/offline';

interface OfflineBannerProps {
  matchId: string;
  lastSeq: number;
  /** True when the scorecard currently on screen came from the localStorage snapshot. */
  restored: boolean;
}

/**
 * Shown while the device has no connection: the page stays readable in read-only mode using the
 * last saved scorecard, and `useMatchStream` keeps retrying the WebSocket / REST resync.
 */
export function OfflineBanner({ matchId, lastSeq, restored }: OfflineBannerProps) {
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    const snapshot = loadMatchSnapshot(matchId);
    setSavedAt(snapshot?.savedAt ?? null);
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [matchId]);

  const savedLabel = savedAt ? ` · saved ${formatSavedAgo(savedAt, now)}` : '';

  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900"
    >
      <div className="flex min-w-0 items-center gap-2">
        <CloudOff className="h-4 w-4 shrink-0 text-amber-600" aria-hidden />
        <p className="leading-snug">
          <span className="font-bold">Offline</span> — showing last saved scorecard (ball #{lastSeq}
          {savedLabel}){restored ? ' · restored from this device' : ''}. Actions are read-only until you
          reconnect.
        </p>
      </div>
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-800">
        <RefreshCw className="h-3 w-3 animate-spin [animation-duration:2.5s]" aria-hidden />
        Reconnecting…
      </span>
    </div>
  );
}
