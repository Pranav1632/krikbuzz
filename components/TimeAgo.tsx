'use client';

import { useEffect, useState } from 'react';
import { formatAgo } from '@/lib/format';

/**
 * Relative time rendered client-side only (avoids SSR/client clock hydration mismatches).
 * Renders an empty placeholder on the server + first client paint, then ticks every 10s.
 */
export function TimeAgo({ iso, className, prefix, suffix }: { iso: string | null | undefined; className?: string; prefix?: string; suffix?: string }) {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [iso]);

  if (!iso) return <span className={className}>—</span>;
  const ms = now === null ? null : now - new Date(iso).getTime();
  return (
    <span className={className} suppressHydrationWarning>
      {ms === null ? '' : `${prefix ?? ''}${formatAgo(ms)}${suffix ?? ''}`}
    </span>
  );
}
