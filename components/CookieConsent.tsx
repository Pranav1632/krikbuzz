'use client';

import { useEffect, useState } from 'react';
import { Cookie, ShieldCheck } from 'lucide-react';
import { getConsent, setConsent, trackEvent } from '@/lib/cookies';

/**
 * First-party cookie consent banner.
 * Explains exactly what Krikbuzz cookies store:
 *  - kb_consent: remembers your choice (essential)
 *  - kb_country: preferred country to rank relevant matches & news
 *  - kb_loved_matches: quick local cache of matches you love
 *  - kb_vid: anonymous visitor ID (only set if you click Accept cookies)
 */
export function CookieConsent() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const choice = getConsent();
    if (!choice) {
      setVisible(true);
    } else if (choice === 'all') {
      trackEvent({ eventType: 'page_view', path: window.location.pathname });
    }
  }, []);

  function choose(choice: 'all' | 'essential') {
    setConsent(choice);
    setVisible(false);
    if (choice === 'all') {
      trackEvent({ eventType: 'page_view', path: window.location.pathname });
    }
  }

  if (!visible) return null;

  return (
    <div
      role="region"
      aria-label="Cookie preferences"
      className="fixed bottom-3 left-3 right-3 z-50 mx-auto max-w-2xl rounded-lg border border-line bg-white/95 p-4 shadow-xl backdrop-blur sm:bottom-5 sm:left-5 sm:right-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
            <Cookie className="h-4 w-4" aria-hidden />
          </span>
          <div className="text-xs leading-relaxed text-slate-600">
            <p className="font-bold text-ink">First-party cookies &amp; personalization</p>
            <p className="mt-0.5">
              We use optional cookies (<code className="font-mono text-[10.5px]">kb_vid</code>,{' '}
              <code className="font-mono text-[10.5px]">kb_country</code>,{' '}
              <code className="font-mono text-[10.5px]">kb_loved_matches</code>) to personalize
              matches and news for your country, remember loved matches, and measure clicks in our
              admin dashboard. No third-party ad trackers.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 sm:flex-col sm:items-stretch lg:flex-row">
          <button
            type="button"
            onClick={() => choose('essential')}
            className="inline-flex h-9 items-center justify-center gap-1 rounded-md border border-line bg-white px-3 text-xs font-semibold text-slate-700 hover:border-slate-400"
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
            Essential only
          </button>
          <button
            type="button"
            onClick={() => choose('all')}
            className="inline-flex h-9 items-center justify-center rounded-md bg-brand px-3.5 text-xs font-semibold text-white hover:bg-brand-dark"
          >
            Accept cookies
          </button>
        </div>
      </div>
    </div>
  );
}
