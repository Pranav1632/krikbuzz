import Link from 'next/link';
import { Radio, SlidersHorizontal } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { AiCommentaryNoticeBar } from './AiCommentaryNoticeBar';

/** Top navigation for the portal pages (home + real live match pages). */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-white/95 backdrop-blur">
      <AiCommentaryNoticeBar />
      <div className="mx-auto flex h-14 w-full max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-6">
          <BrandLogo />
          <nav aria-label="Primary" className="hidden items-center gap-5 text-[13px] font-semibold text-slate-600 md:flex">
            <Link href="/#live-scores" className="transition-colors hover:text-brand">
              Live Scores
            </Link>
            <Link href="/#news" className="transition-colors hover:text-brand">
              News
            </Link>
            <Link href="/match/demo" className="transition-colors hover:text-brand">
              Match Centre
            </Link>
          </nav>
        </div>
        <div className="flex items-center gap-3">
          <Link href="/#live-scores" className="text-[12px] font-semibold text-slate-600 transition-colors hover:text-brand md:hidden">
            Scores
          </Link>
          <Link href="/#news" className="text-[12px] font-semibold text-slate-600 transition-colors hover:text-brand md:hidden">
            News
          </Link>
          <Link
            href="/match/demo"
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-[12px] font-semibold text-white transition-colors hover:bg-brand-dark"
          >
            <Radio className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Match Centre</span>
            <span className="sm:hidden">Live</span>
          </Link>
          {/* Added button for invigilator / judge to configure as per their need */}
          <Link
            href="/admin"
            title="Admin operator controls (for invigilator / judge to configure AI & cadence)"
            aria-label="Open admin configuration panel"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-white px-2.5 text-[12px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-ink"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Admin</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
