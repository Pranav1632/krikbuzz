import Link from 'next/link';
import { Radio, SlidersHorizontal } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { AiCommentaryNoticeBar } from './AiCommentaryNoticeBar';

/** Top navigation for the portal pages (home + real live match pages). */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-white/95 backdrop-blur">
      <AiCommentaryNoticeBar />
      <div className="mx-auto flex h-16 w-full max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-7">
          <BrandLogo />
          <nav aria-label="Primary" className="hidden items-center gap-6 text-[14.5px] font-semibold text-ink/80 md:flex">
            <Link href="/#live-scores" className="transition-colors hover:text-brand">
              Live Scores
            </Link>
            <Link href="/#news" className="transition-colors hover:text-brand">
              News
            </Link>
            <Link href="/match/demo" className="transition-colors hover:text-turf">
              Match Centre
            </Link>
          </nav>
        </div>
        <div className="flex items-center gap-2.5 sm:gap-3">
          <Link href="/#live-scores" className="text-[13.5px] font-semibold text-ink/80 transition-colors hover:text-brand md:hidden">
            Scores
          </Link>
          <Link href="/#news" className="text-[13.5px] font-semibold text-ink/80 transition-colors hover:text-brand md:hidden">
            News
          </Link>
          <Link
            href="/match/demo"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-[13.5px] font-semibold text-white shadow-sm transition-colors hover:bg-brand-dark"
          >
            <Radio className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">Match Centre</span>
            <span className="sm:hidden">Live</span>
          </Link>
          {/* Added button for invigilator / judge to configure as per their need */}
          <Link
            href="/admin"
            title="Admin operator controls (for invigilator / judge to configure AI & cadence)"
            aria-label="Open admin configuration panel"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-white px-3 text-[13.5px] font-semibold text-ink transition-colors hover:border-turf/40 hover:bg-turf-soft hover:text-turf"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">Admin</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
