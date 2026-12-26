import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { RealMatchClient } from '@/components/RealMatchClient';
import { getLiveMatchDetailForPage } from '@/server/services/liveService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const decoded = decodeURIComponent(id);
  if (decoded === 'demo') return { title: 'Match Centre — Live Demo' };
  const payload = await getLiveMatchDetailForPage(decoded);
  if (!payload) return { title: 'Live Match' };
  const { team1, team2, matchDesc } = payload.match;
  return {
    title: `${team1.shortName} vs ${team2.shortName}${matchDesc ? ` — ${matchDesc}` : ''}`,
    description: `Live score, scorecard and commentary for ${team1.name} vs ${team2.name}.`,
  };
}

/**
 * Real Cricbuzz match centre: `/match/cb-<id>` (or `/match/<numericId>`). Loads the cached
 * detail payload on the server when warm, and the client keeps it fresh every 10 s.
 * `/match/demo` serves the interactive demo Match Centre instead.
 */
export default async function LiveMatchPage({ params }: PageProps) {
  const { id } = await params;
  const decoded = decodeURIComponent(id);
  if (decoded === 'demo') redirect('/match/demo');

  const initial = await getLiveMatchDetailForPage(decoded);

  return (
    <div className="flex min-h-dvh flex-col bg-paper">
      <SiteHeader />
      <main className="flex-1">
        <RealMatchClient id={decoded} initial={initial} />
      </main>
      <SiteFooter />
    </div>
  );
}
