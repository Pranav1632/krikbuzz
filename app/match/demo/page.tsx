import type { Metadata } from 'next';
import { MatchCentre } from '@/components/MatchCentre';
import type { StreamInitial } from '@/hooks/useMatchStream';
import { getMatchDetail, listMatchSummaries } from '@/server/services/matchService';
import { getRecentChat } from '@/server/services/chatService';
import type { SummaryView } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const metadata: Metadata = {
  title: 'Match Centre — Live Demo',
  description:
    'Ball-by-ball updates, over predictions, fan chat, leaderboard, innings summaries and Ask-the-match over a raw WebSocket.',
};

/**
 * Server-rendered Match Centre for the always-on demo match: loads the live match snapshot,
 * recent balls, recent chat and innings summaries straight from Postgres, then hands off to the
 * client for the WS stream. `dynamic = "force-dynamic"` guarantees every request gets a fresh
 * snapshot (no cached score).
 */
export default async function DemoMatchPage() {
  try {
    const matches = await listMatchSummaries();
    const selected = matches.find((item) => item.id === 'demo') ?? matches[0];
    if (!selected) {
      return (
        <MatchCentre
          initial={null}
          loadError="No live match is on the schedule yet. The demo match is seeded automatically when the server boots — try retry in a moment."
        />
      );
    }

    const [detail, chat] = await Promise.all([
      getMatchDetail(selected.id),
      getRecentChat(selected.id, 60),
    ]);

    const summaries: SummaryView[] = detail.summaries
      .filter((item) => typeof item.summary === 'string' && item.summary.length > 0)
      .map((item) => ({
        id: item.id,
        cycle: item.cycle,
        innings: item.innings,
        summary: item.summary as string,
        highlights: Array.isArray(item.highlights) ? item.highlights : [],
        source: item.source ?? null,
        createdAt: item.createdAt,
      }));

    const initial: StreamInitial = {
      match: {
        id: detail.id,
        name: detail.name,
        teams: detail.teams,
        status: detail.status,
        cycle: detail.cycle,
        innings: detail.innings,
        score: detail.score,
        prediction: detail.prediction,
        lastSeq: detail.lastSeq,
        lastBallAt: detail.lastBallAt,
        target: detail.target,
        runsNeeded: detail.runsNeeded,
        ballsRemaining: detail.ballsRemaining,
        requiredRate: detail.requiredRate,
        striker: detail.striker,
        nonStriker: detail.nonStriker,
        bowler: detail.bowler,
        lastWicket: detail.lastWicket,
      },
      balls: detail.recentBalls,
      chat,
      summaries,
    };

    return <MatchCentre initial={initial} />;
  } catch (err) {
    console.error('[page] failed to load the match centre:', err);
    return (
      <MatchCentre
        initial={null}
        loadError="We couldn't reach the live match feed. The server may still be starting up — hit retry in a moment."
      />
    );
  }
}
