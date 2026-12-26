import type { ChatMessage, LeaderboardResponse, MatchSummary, SummaryView, WireBall } from './types';

/**
 * Client-side offline snapshot helpers (localStorage).
 *
 * `useMatchStream` mirrors the latest {match, last 60 balls, last 20 chat, summaries} on every
 * update; the match centre restores it when the page loads offline so the last saved scorecard
 * is readable without a network connection. The leaderboard keeps its own smaller snapshot.
 */
export interface MatchSnapshot {
  v: 1;
  savedAt: number;
  match: MatchSummary;
  balls: WireBall[];
  chat: ChatMessage[];
  summaries: SummaryView[];
}

const SNAPSHOT_PREFIX = 'krikbuzz.snapshot.v1.';
const LAST_MATCH_KEY = 'krikbuzz.lastMatchId.v1';
const LEADERBOARD_PREFIX = 'krikbuzz.leaderboard.v1.';

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function saveMatchSnapshot(matchId: string, data: Omit<MatchSnapshot, 'v' | 'savedAt'>): void {
  const store = storage();
  if (!store) return;
  try {
    const snapshot: MatchSnapshot = {
      v: 1,
      savedAt: Date.now(),
      match: data.match,
      balls: data.balls.slice(-60),
      chat: data.chat.slice(-20),
      summaries: data.summaries.slice(0, 4),
    };
    store.setItem(`${SNAPSHOT_PREFIX}${matchId}`, JSON.stringify(snapshot));
    store.setItem(LAST_MATCH_KEY, matchId);
  } catch {
    // quota or private mode — offline mirroring is best-effort
  }
}

export function loadMatchSnapshot(matchId: string): MatchSnapshot | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(`${SNAPSHOT_PREFIX}${matchId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MatchSnapshot> | null;
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.savedAt !== 'number' ||
      !parsed.match ||
      typeof parsed.match.id !== 'string' ||
      !Array.isArray(parsed.balls) ||
      !Array.isArray(parsed.chat) ||
      !Array.isArray(parsed.summaries)
    ) {
      return null;
    }
    return parsed as MatchSnapshot;
  } catch {
    return null;
  }
}

export function loadLastMatchSnapshot(): MatchSnapshot | null {
  const store = storage();
  if (!store) return null;
  try {
    const matchId = store.getItem(LAST_MATCH_KEY);
    return matchId ? loadMatchSnapshot(matchId) : null;
  } catch {
    return null;
  }
}

export function saveLeaderboardSnapshot(matchId: string, data: LeaderboardResponse): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(
      `${LEADERBOARD_PREFIX}${matchId}`,
      JSON.stringify({ savedAt: Date.now(), data }),
    );
  } catch {
    // best-effort
  }
}

export function loadLeaderboardSnapshot(
  matchId: string,
): { savedAt: number; data: LeaderboardResponse } | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(`${LEADERBOARD_PREFIX}${matchId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; data?: LeaderboardResponse } | null;
    if (!parsed || typeof parsed.savedAt !== 'number' || !parsed.data) return null;
    return { savedAt: parsed.savedAt, data: parsed.data };
  } catch {
    return null;
  }
}

export function formatSavedAgo(savedAt: number, nowMs: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((nowMs - savedAt) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}
