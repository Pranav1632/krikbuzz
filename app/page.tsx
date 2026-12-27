import { BarChart3, MessageCircle, Radio, Sparkles, Trophy } from 'lucide-react';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { HomeLiveScores } from '@/components/HomeLiveScores';
import { HomeNews } from '@/components/HomeNews';
import { DemoMatchCard } from '@/components/DemoMatchCard';
import { getLiveMatchesForPage } from '@/server/services/liveService';
import { listNews, listNewsCategories } from '@/server/services/newsService';
import { listMatchSummaries } from '@/server/services/matchService';
import type { MatchSummary } from '@/lib/types';
import type { LiveMatchesResponse, NewsCategoriesResponse, NewsListResponse } from '@/lib/portal-types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function safe<T>(label: string, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (err) {
    console.warn(`[home] ${label} unavailable:`, err instanceof Error ? err.message : err);
    return null;
  }
}

const CENTRE_FEATURES = [
  { icon: BarChart3, title: 'Ball-by-ball feed', text: 'Every delivery with grounded commentary, newest first.' },
  { icon: Sparkles, title: 'Predict the over', text: 'Call the runs bucket; exact = 10 pts, adjacent = 3 pts.' },
  { icon: Trophy, title: 'Live leaderboard', text: 'Ranked by points, then exact hits, updated after each over.' },
  { icon: MessageCircle, title: 'Fan chat + Ask', text: 'Moderated chat and a match assistant grounded in the scorecard.' },
];

/**
 * Portal home: real live scores (Cricbuzz), the cricket news desk, and a sidebar entry point to
 * the interactive demo Match Centre. Everything is server-rendered from the same cache-backed
 * services the JSON API uses, then kept fresh on the client.
 */
export default async function HomePage() {
  const fetchedAtIso = new Date().toISOString();

  const [live, news, categories, demoMatch] = await Promise.all([
    getLiveMatchesForPage() as Promise<LiveMatchesResponse | null>,
    safe('news', () => listNews({ limit: 18 }) as Promise<NewsListResponse>),
    safe('news categories', () => listNewsCategories() as Promise<NewsCategoriesResponse>),
    safe('demo match', async () => {
      const matches = await listMatchSummaries();
      return (matches.find((item) => item.id === 'demo') ?? matches[0] ?? null) as MatchSummary | null;
    }),
  ]);

  const liveCount = live?.matches.filter((m) => m.stateGroup === 'live' || m.stateGroup === 'break').length ?? 0;

  return (
    <div className="flex min-h-dvh flex-col bg-paper">
      <SiteHeader />

      {/* Slim editorial masthead strip */}
      <div className="kb-masthead border-b border-line">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 text-[13px] text-slate-600 sm:px-6">
          <p className="flex items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-2.5 py-0.5 text-[12px] font-bold text-brand ring-1 ring-red-200/70">
              <span className="relative flex h-2 w-2" aria-hidden>
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-brand" />
              </span>
              Live desk
            </span>
            <span className="hidden text-slate-300 sm:inline" aria-hidden>
              |
            </span>
            <span className="hidden font-medium text-ink/80 sm:inline">
              {live ? `${liveCount} match${liveCount === 1 ? '' : 'es'} in play · ${live.matches.length} on the board` : 'Scores loading'}
              {news ? ` · ${news.total} stories on the desk` : ''}
            </span>
          </p>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px]">
            <a href="#live-scores" className="font-semibold text-ink/80 transition-colors hover:text-brand">
              Live Scores
            </a>
            <a href="#news" className="font-semibold text-ink/80 transition-colors hover:text-brand">
              News
            </a>
            <a href="/match/demo" className="font-semibold text-turf transition-colors hover:text-brand">
              Match Centre
            </a>
          </p>
        </div>
      </div>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
          {/* Main editorial column */}
          <div className="min-w-0 space-y-10">
            <HomeLiveScores initial={live} />
            <HomeNews initial={news} initialCategories={categories} fetchedAtIso={fetchedAtIso} />
          </div>

          {/* Sidebar */}
          <aside className="min-w-0 space-y-6 lg:sticky lg:top-[108px]">
            <DemoMatchCard initial={demoMatch} />

            <section aria-label="Inside the Match Centre" className="kb-surface border-t-[3px] border-t-turf p-5">
              <h2 className="flex items-center gap-2 border-b border-line pb-3 text-[16px] font-bold text-ink">
                <Radio className="h-4 w-4 text-turf" aria-hidden />
                Inside the Match Centre
              </h2>
              <ul className="mt-4 space-y-4">
                {CENTRE_FEATURES.map(({ icon: Icon, title, text }) => (
                  <li key={title} className="flex items-start gap-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-turf-soft text-turf ring-1 ring-turf/15">
                      <Icon className="h-4 w-4" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[14.5px] font-semibold text-ink">{title}</p>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-slate-600">{text}</p>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-4 border-t border-line pt-3 text-[12.5px] leading-relaxed text-slate-500">
                The demo match is simulated on the server and streams over a raw WebSocket with reconnect
                replay. Live scores above come from Cricbuzz and refresh automatically.
              </p>
            </section>
          </aside>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
