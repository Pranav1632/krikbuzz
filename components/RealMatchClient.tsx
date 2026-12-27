'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CalendarClock, Heart, Lock, MapPin, RefreshCw, Sparkles, Target } from 'lucide-react';
import {
  ApiClientError,
  enhanceLiveCommentaryApi,
  getLiveMatchDetail,
  getLiveMatchInsights,
  getMatchLoves,
  toggleMatchLoveApi,
  type AuthResponse,
} from '@/lib/api';
import {
  AUTH_STORAGE_KEY,
  getPreferredCountry,
  getVisitorId,
  readLovedMatchesCookie,
  readStoredAuthToken,
  trackEvent,
  writeLovedMatchesCookie,
} from '@/lib/cookies';
import type {
  LiveBatter,
  LiveBowler,
  LiveMatchDetail,
  LiveMatchDetailResponse,
  LiveMatchInsightsResponse,
  LiveMiniScore,
  LiveScorecardInnings,
  LiveTeamRef,
} from '@/lib/portal-types';
import { cn, formatOvers, formatStartIst, teamTone } from '@/lib/format';
import { LiveMatchInsights, WinProbStrip } from './LiveMatchInsights';
import { LiveAskPanel } from './LiveAskPanel';
import { AuthModal } from './AuthModal';

interface RealMatchClientProps {
  id: string;
  initial: LiveMatchDetailResponse | null;
}

const POLL_MS = 10_000;

function scoresForTeam(match: LiveMatchDetail, team: LiveTeamRef): string[] {
  return match.scores
    .filter((row) => {
      if (row.teamId !== null && team.id !== null) return row.teamId === team.id;
      return row.teamName.toLowerCase() === team.name.toLowerCase();
    })
    .map((row) => `${row.runs}/${row.wickets} (${formatOvers(row.overs)} ov)`);
}

function StatePill({ match }: { match: LiveMatchDetail }) {
  if (match.stateGroup === 'live') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand">
        <span className="kb-pulse h-1.5 w-1.5 rounded-full bg-brand" aria-hidden />
        Live
      </span>
    );
  }
  const label =
    match.stateGroup === 'break'
      ? match.state || 'Break'
      : match.stateGroup === 'completed'
        ? match.state || 'Completed'
        : 'Upcoming';
  return (
    <span
      className={cn(
        'shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide',
        match.stateGroup === 'break'
          ? 'border-amber-200 bg-amber-50 text-amber-700'
          : match.stateGroup === 'completed'
            ? 'border-slate-200 bg-slate-100 text-slate-600'
            : 'border-slate-200 bg-white text-slate-500',
      )}
    >
      {label}
    </span>
  );
}

function batterOversText(batter: LiveBatter): string {
  return `${batter.runs} (${batter.balls}b, ${batter.fours}x4, ${batter.sixes}x6)`;
}

function MiniScoreCard({ match, mini }: { match: LiveMatchDetail; mini: LiveMiniScore }) {
  const chasing = mini.target !== null && mini.runsNeeded !== null;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="rounded-md border border-line bg-slate-50 p-3.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">At the crease</p>
        <div className="mt-2 space-y-2">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="font-semibold text-ink">
              {mini.striker?.name ?? '—'}
              {mini.striker?.isStriker ? <span className="text-emerald-600"> *</span> : null}
            </span>
            <span className="font-mono text-xs tabular-nums text-slate-600">
              {mini.striker ? batterOversText(mini.striker) : ''}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-slate-600">{mini.nonStriker?.name ?? '—'}</span>
            <span className="font-mono text-xs tabular-nums text-slate-500">
              {mini.nonStriker ? batterOversText(mini.nonStriker) : ''}
            </span>
          </div>
        </div>
        {mini.bowler && (
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-2.5 text-xs">
            <span className="text-slate-500">
              Bowling: <span className="font-semibold text-ink">{mini.bowler.name}</span>
            </span>
            <span className="font-mono tabular-nums text-slate-600">
              {mini.bowler.overs}-{mini.bowler.maidens}-{mini.bowler.runs}-{mini.bowler.wickets}
            </span>
          </div>
        )}
        {mini.lastWicket && (
          <p className="mt-2 truncate text-[11px] text-slate-500" title={mini.lastWicket}>
            Last wicket: {mini.lastWicket}
          </p>
        )}
      </div>

      <div className="rounded-md border border-line bg-slate-50 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">Match equation</p>
          {mini.partnership && <span className="text-[11px] font-medium text-slate-600">Partnership {mini.partnership}</span>}
        </div>
        {chasing ? (
          <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] font-semibold text-amber-900">
            <p className="flex items-center gap-1.5">
              <Target className="h-3.5 w-3.5 text-amber-600" aria-hidden />
              {mini.batTeamName} need {mini.runsNeeded} run{mini.runsNeeded === 1 ? '' : 's'} from {mini.ballsRemaining ?? '—'}{' '}
              ball{mini.ballsRemaining === 1 ? '' : 's'}
            </p>
            <p className="mt-1 text-[11px] font-medium text-amber-800/80">
              Target {mini.target}
              {mini.currentRunRate !== null ? ` · CRR ${mini.currentRunRate.toFixed(2)}` : ''}
              {mini.requiredRunRate !== null ? ` · RRR ${mini.requiredRunRate.toFixed(2)}` : ''}
            </p>
          </div>
        ) : (
          <p className="mt-2 text-[13px] text-slate-600">
            {mini.batTeamShortName} {mini.runs}/{mini.wickets} after {mini.overs} overs
          </p>
        )}
        <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
          {mini.recentOvsStats && <span>Last 5 ov: {mini.recentOvsStats}</span>}
          {mini.maxOvers && <span>{mini.maxOvers}-over match</span>}
          {mini.batTeamName && <span>{mini.batTeamName} batting</span>}
        </div>
        <p className="mt-2 text-[11px] text-slate-400">{match.header.status}</p>
      </div>
    </div>
  );
}

function ScorecardTable({ innings }: { innings: LiveScorecardInnings }) {
  const batted = innings.batsmen.filter((b) => b.balls > 0 || b.runs > 0 || b.outDesc || b.isStriker);
  const didNotBat = innings.yetToBat;

  return (
    <article className="overflow-hidden rounded-lg border border-line bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-slate-50 px-4 py-2.5">
        <h3 className="text-sm font-bold text-ink">
          {innings.teamName} <span className="font-medium text-slate-500">innings</span>
        </h3>
        <p className="text-sm font-bold tabular-nums text-ink">
          {innings.runs}/{innings.wickets}
          <span className="ml-1 text-xs font-medium text-slate-500">({innings.overs} ov · RR {innings.runRate.toFixed(2)})</span>
        </p>
      </header>

      {/* Batting */}
      <div className="kb-scroll overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line text-[10px] uppercase tracking-wider text-slate-400">
              <th scope="col" className="px-4 py-2 font-bold">Batting</th>
              <th scope="col" className="px-2 py-2 text-right font-bold">R</th>
              <th scope="col" className="px-2 py-2 text-right font-bold">B</th>
              <th scope="col" className="px-2 py-2 text-right font-bold">4s</th>
              <th scope="col" className="px-2 py-2 text-right font-bold">6s</th>
              <th scope="col" className="px-4 py-2 text-right font-bold">SR</th>
            </tr>
          </thead>
          <tbody>
            {batted.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-4 text-xs text-slate-500">
                  Batting card not available yet.
                </td>
              </tr>
            ) : (
              batted.map((bat) => (
                <tr key={`${bat.id ?? bat.name}-${bat.name}`} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-2 align-top">
                    <p className={cn('font-semibold', bat.isStriker ? 'text-ink' : 'text-slate-700')}>
                      {bat.name}
                      {bat.isStriker && <span className="ml-0.5 text-emerald-600">*</span>}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">{bat.outDesc ?? (bat.isStriker ? 'not out' : '')}</p>
                  </td>
                  <td className="px-2 py-2 text-right font-bold tabular-nums text-ink">{bat.runs}</td>
                  <td className="px-2 py-2 text-right tabular-nums text-slate-600">{bat.balls}</td>
                  <td className="px-2 py-2 text-right tabular-nums text-slate-600">{bat.fours}</td>
                  <td className="px-2 py-2 text-right tabular-nums text-slate-600">{bat.sixes}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-600">
                    {Number.isFinite(bat.strikeRate) ? bat.strikeRate.toFixed(2) : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-[12px]">
        <span className="text-slate-500">
          Extras <span className="font-semibold text-ink">{innings.extras}</span>
          {innings.extrasDetail ? <span className="text-slate-400"> ({innings.extrasDetail})</span> : null}
        </span>
        <span className="text-[11px] text-slate-400">
          {didNotBat.length > 0 ? `Yet to bat: ${didNotBat.join(', ')}` : 'All batters used'}
        </span>
      </div>

      {/* Bowling */}
      <div className="border-t border-line">
        <div className="kb-scroll overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-line bg-slate-50/60 text-[10px] uppercase tracking-wider text-slate-400">
                <th scope="col" className="px-4 py-2 font-bold">Bowling</th>
                <th scope="col" className="px-2 py-2 text-right font-bold">O</th>
                <th scope="col" className="px-2 py-2 text-right font-bold">M</th>
                <th scope="col" className="px-2 py-2 text-right font-bold">R</th>
                <th scope="col" className="px-2 py-2 text-right font-bold">W</th>
                <th scope="col" className="px-4 py-2 text-right font-bold">Econ</th>
              </tr>
            </thead>
            <tbody>
              {innings.bowlers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-4 text-xs text-slate-500">
                    Bowling figures not available yet.
                  </td>
                </tr>
              ) : (
                innings.bowlers.map((bowl) => (
                  <tr key={`${bowl.id ?? bowl.name}-${bowl.name}`} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-2 font-semibold text-slate-700">{bowl.name}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-slate-600">{bowl.overs}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-slate-600">{bowl.maidens}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-slate-600">{bowl.runs}</td>
                    <td className="px-2 py-2 text-right font-bold tabular-nums text-ink">{bowl.wickets}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-600">
                      {Number.isFinite(bowl.economy) ? bowl.economy.toFixed(2) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </article>
  );
}

function metricTone(item: LiveMatchDetail['commentary'][number]): string {
  if (item.isWicket) return 'border-red-600 bg-red-600 text-white';
  if (item.isBoundary) return 'border-emerald-600 bg-emerald-600 text-white';
  if (!item.ballMetric) return 'border-line bg-white text-slate-500';
  return 'border-slate-200 bg-slate-100 text-slate-700';
}

export function RealMatchClient({ id, initial }: RealMatchClientProps) {
  const [payload, setPayload] = useState<LiveMatchDetailResponse | null>(initial);
  const [loading, setLoading] = useState(!initial);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [tab, setTab] = useState<'scorecard' | 'insights' | 'commentary' | 'ask'>('scorecard');
  const [insights, setInsights] = useState<LiveMatchInsightsResponse | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [aiCommEnabled, setAiCommEnabled] = useState(false);
  const [aiCommLoading, setAiCommLoading] = useState(false);
  const [aiCommLines, setAiCommLines] = useState<Record<string, { text: string; source: 'ai' | 'fallback' }>>({});
  const [aiCommError, setAiCommError] = useState<string | null>(null);
  const [loved, setLoved] = useState(false);
  const [loveCount, setLoveCount] = useState(0);
  const aliveRef = useRef(true);
  const requestId = useRef(0);

  const runAiCommentary = useCallback(
    async (token: string) => {
      setAiCommLoading(true);
      setAiCommError(null);
      try {
        const res = await enhanceLiveCommentaryApi(id, token);
        if (!aliveRef.current) return;
        setAiCommLines(res.enhanced);
        setAiCommEnabled(true);
      } catch (err) {
        if (!aliveRef.current) return;
        if (err instanceof ApiClientError && err.status === 401) {
          setAuthToken(null);
          setAuthOpen(true);
        } else {
          setAiCommError(err instanceof Error ? err.message : 'Could not enable AI commentary.');
        }
      } finally {
        if (aliveRef.current) setAiCommLoading(false);
      }
    },
    [id],
  );

  function handleToggleAiCommentary() {
    if (aiCommEnabled) {
      setAiCommEnabled(false);
      return;
    }
    const token = authToken ?? readStoredAuthToken();
    if (!token) {
      setAuthOpen(true);
      return;
    }
    setAuthToken(token);
    void runAiCommentary(token);
  }

  function handleAuthenticated(auth: AuthResponse) {
    try {
      window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
    } catch {
      // ignore storage errors
    }
    setAuthToken(auth.token);
    setAuthOpen(false);
    void runAiCommentary(auth.token);
  }

  async function handleLoveMatch() {
    const label = match ? `${match.team1.shortName} vs ${match.team2.shortName}` : id;
    const wasLoved = loved;
    setLoved(!wasLoved);
    setLoveCount((c) => Math.max(0, c + (wasLoved ? -1 : 1)));
    const nextCookie = readLovedMatchesCookie();
    if (wasLoved) nextCookie.delete(id);
    else nextCookie.add(id);
    writeLovedMatchesCookie(nextCookie);
    try {
      const res = await toggleMatchLoveApi({
        matchId: id,
        matchLabel: label,
        visitorId: getVisitorId(),
        country: getPreferredCountry(),
        token: authToken ?? readStoredAuthToken(),
      });
      setLoved(res.loved);
      setLoveCount(res.count);
    } catch {
      // keep optimistic UI
    }
  }

  const loadInsights = useCallback(
    async (forceRefresh = false) => {
      setInsightsLoading(true);
      try {
        const res = await getLiveMatchInsights(id, { refresh: forceRefresh });
        if (aliveRef.current) setInsights(res);
      } catch {
        // leave previous insights visible if transient failure
      } finally {
        if (aliveRef.current) setInsightsLoading(false);
      }
    },
    [id],
  );

  const refresh = useCallback(
    async (quiet = false) => {
      const rid = ++requestId.current;
      if (!quiet) setRefreshing(true);
      try {
        const res = await getLiveMatchDetail(id);
        if (!aliveRef.current || rid !== requestId.current) return;
        setPayload(res);
        setError(null);
        setNotFound(false);
      } catch (err) {
        if (!aliveRef.current || rid !== requestId.current) return;
        const message = err instanceof Error ? err.message : 'Could not refresh this match.';
        if (/not found/i.test(message)) setNotFound(true);
        setError(message);
      } finally {
        if (aliveRef.current && rid === requestId.current) {
          setLoading(false);
          if (!quiet) setRefreshing(false);
        }
      }
    },
    [id],
  );

  useEffect(() => {
    aliveRef.current = true;
    const storedToken = readStoredAuthToken();
    if (storedToken) setAuthToken(storedToken);
    setLoved(readLovedMatchesCookie().has(id));
    void getMatchLoves(storedToken)
      .then((res) => {
        if (!aliveRef.current) return;
        setLoveCount(res.counts[id] ?? 0);
        if (res.lovedByMe.includes(id)) setLoved(true);
      })
      .catch(() => undefined);
    const label = initial?.match ? `${initial.match.team1.shortName} vs ${initial.match.team2.shortName}` : id;
    trackEvent({ eventType: 'match_click', matchId: id, matchLabel: label, path: `/match/${id}` });
    if (!initial) void refresh();
    void loadInsights(false);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(true);
    }, POLL_MS);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void refresh(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      aliveRef.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [id, initial, loadInsights, refresh]);

  const match = payload?.match ?? null;

  const headerScores = useMemo(() => {
    if (!match) return [];
    return ([match.team1, match.team2] as const).map((team) => ({
      team,
      lines: scoresForTeam(match, team),
    }));
  }, [match]);

  if (!match) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
        <Link href="/" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-brand">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          Back to live scores
        </Link>
        <div className="mt-4 rounded-lg border border-line bg-white p-6 text-center shadow-sm">
          {notFound ? (
            <>
              <h1 className="text-lg font-bold text-ink">Match not found</h1>
              <p className="mt-1.5 text-sm text-slate-600">
                We couldn&apos;t find a live match with id &ldquo;{id}&rdquo;. It may have rolled off the
                Cricbuzz feed — the home page lists every match currently on the board.
              </p>
            </>
          ) : loading && !error ? (
            <>
              <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-brand" aria-hidden />
              <p className="mt-3 text-sm font-semibold text-slate-700">Loading the match centre…</p>
            </>
          ) : (
            <>
              <h1 className="text-lg font-bold text-ink">Could not load this match</h1>
              <p className="mt-1.5 text-sm text-slate-600">{error ?? 'The live feed is taking a moment to respond.'}</p>
              <button
                type="button"
                onClick={() => void refresh()}
                className="mt-4 inline-flex items-center gap-2 rounded-md bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-dark"
              >
                <RefreshCw className="h-4 w-4" aria-hidden />
                Try again
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  const startIst = formatStartIst(match.startDate);
  const statusLine = match.header.status || match.status;
  const resultLine = match.header.result;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/#live-scores" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-brand">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          All live scores
        </Link>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleLoveMatch()}
            aria-pressed={loved}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors',
              loved
                ? 'border-red-200 bg-red-50 text-brand'
                : 'border-line bg-white text-slate-600 hover:border-red-200 hover:text-brand',
            )}
            aria-label={loved ? 'Remove match love' : 'Love this match'}
          >
            <Heart className={cn('h-3.5 w-3.5', loved && 'fill-brand')} aria-hidden />
            <span>{loved ? 'Loved' : 'Love'}</span>
            {loveCount > 0 && <span className="tabular-nums">{loveCount}</span>}
          </button>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 transition-colors hover:border-slate-300 hover:text-ink disabled:opacity-60"
            aria-label="Refresh match"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} aria-hidden />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          Showing the last loaded data — {error}
          <button type="button" onClick={() => void refresh()} className="font-semibold underline underline-offset-2">
            Retry
          </button>
        </div>
      )}

      {/* Match header */}
      <section aria-label="Match score" className="kb-surface mt-3 overflow-hidden border-t-[3px] border-t-turf">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-turf px-4 py-3 text-white sm:px-5">
          <p className="min-w-0 truncate text-[13.5px] font-medium text-emerald-50">
            <span className="font-bold text-white">{match.seriesName}</span>
            {match.matchDesc ? ` · ${match.matchDesc}` : ''}
          </p>
          <StatePill match={match} />
        </div>

        <div className="p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 space-y-3">
              {headerScores.map(({ team, lines }) => (
                <div key={team.id ?? team.name} className="flex items-center gap-3">
                  <span className={cn('grid h-8 w-12 shrink-0 place-items-center rounded-md text-[12px] font-bold tracking-wide', teamTone(team.name))}>
                    {team.shortName}
                  </span>
                  <span className="font-display text-[19px] font-bold tracking-tight text-ink sm:text-[22px]">{team.name}</span>
                  {lines.length > 0 && (
                    <span className="ml-1 font-display text-[18px] font-bold tabular-nums text-ink sm:text-[21px]">
                      {lines.join(' & ')}
                    </span>
                  )}
                </div>
              ))}
            </div>
            <div className="min-w-0 text-left text-[13px] leading-relaxed text-slate-600 sm:text-right">
              {statusLine && <p className="text-[14.5px] font-bold text-ink">{statusLine}</p>}
              {resultLine && resultLine !== statusLine && <p className="text-emerald-700">{resultLine}</p>}
              {match.header.venue && (
                <p className="mt-1 inline-flex items-center gap-1">
                  <MapPin className="h-3 w-3 shrink-0 text-slate-400" aria-hidden />
                  {match.header.venue}
                </p>
              )}
              {match.header.toss && <p>{match.header.toss}</p>}
              {match.stateGroup === 'upcoming' && startIst && (
                <p className="inline-flex items-center gap-1">
                  <CalendarClock className="h-3 w-3 shrink-0 text-slate-400" aria-hidden />
                  Starts {startIst}
                </p>
              )}
            </div>
          </div>

          {match.miniscore && (
            <div className="mt-4 border-t border-line pt-4">
              <MiniScoreCard match={match} mini={match.miniscore} />
            </div>
          )}

          {insights && (
            <div className="mt-4 border-t border-line pt-4">
              <WinProbStrip analytics={insights.analytics} />
            </div>
          )}
        </div>
      </section>

      {/* Tabs */}
      <div className="kb-scroll mt-4 flex items-center gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label="Match details">
        {(
          [
            { key: 'scorecard', label: 'Scorecard', count: match.scorecard.length },
            { key: 'insights', label: 'AI & Graphs', count: null },
            { key: 'commentary', label: 'Commentary', count: match.commentary.filter((c) => c.type === 'commentary').length },
            { key: 'ask', label: 'Ask AI', count: null },
          ] as const
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={cn(
              '-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-[14.5px] font-semibold transition-colors',
              tab === item.key ? 'border-brand text-brand' : 'border-transparent text-slate-600 hover:text-ink',
            )}
          >
            {(item.key === 'insights' || item.key === 'ask') && (
              <Sparkles className="h-3.5 w-3.5 text-brand" aria-hidden />
            )}
            {item.label}
            {item.count !== null && (
              <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums', tab === item.key ? 'bg-brand-soft text-brand' : 'bg-slate-100 text-slate-500')}>
                {item.count}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="mt-4">
        {tab === 'insights' ? (
          <LiveMatchInsights
            match={match}
            insights={insights}
            loading={insightsLoading}
            onRefreshAi={() => void loadInsights(true)}
          />
        ) : tab === 'ask' ? (
          <LiveAskPanel matchId={match.id} />
        ) : tab === 'scorecard' ? (
          match.scorecard.length === 0 ? (
            <EmptyPanel text="The scorecard has not been published for this match yet. It usually appears once the toss has happened." />
          ) : (
            <div className="space-y-4">
              {match.scorecard.map((innings) => (
                <ScorecardTable key={innings.inningsId} innings={innings} />
              ))}
            </div>
          )
        ) : match.commentary.length === 0 ? (
          <EmptyPanel text="Ball-by-ball commentary has not started for this match yet." />
        ) : (
          <div className="space-y-3">
            {/* Optional AI commentary toggle (sign-in compulsory) */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-white px-3.5 py-2.5 shadow-sm">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-bold text-ink">
                  <Sparkles className="h-3.5 w-3.5 text-brand" aria-hidden />
                  Optional AI Commentary
                  {!authToken && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[9.5px] font-semibold text-slate-600">
                      <Lock className="h-2.5 w-2.5" aria-hidden />
                      Sign in required
                    </span>
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Off by default to stay fast &amp; save AI quota. Sign in to punch up the latest lines with grounded AI.
                </p>
              </div>
              <button
                type="button"
                disabled={aiCommLoading}
                onClick={handleToggleAiCommentary}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60',
                  aiCommEnabled
                    ? 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'border-brand bg-brand text-white hover:bg-brand-dark',
                )}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden />
                {aiCommLoading
                  ? 'Enabling AI…'
                  : aiCommEnabled
                    ? 'AI Commentary On (Turn Off)'
                    : 'Enable AI Commentary'}
              </button>
            </div>
            {aiCommError && (
              <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {aiCommError}
              </p>
            )}
            <ol className="space-y-2">
              {match.commentary.map((item) => {
                if (item.type === 'over-separator') {
                  return (
                    <li key={item.key} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-slate-100 px-3.5 py-2 text-xs">
                      <span className="font-bold text-ink">Over {item.over ?? ''}</span>
                      <span className="text-slate-600">
                        {item.overRuns !== null && item.overRuns !== undefined ? `${item.overRuns} run${item.overRuns === 1 ? '' : 's'} · ` : ''}
                        {item.overSummary ?? ''}
                      </span>
                    </li>
                  );
                }
                if (item.type !== 'commentary') return null;
                const upgraded = aiCommEnabled ? aiCommLines[item.key] : undefined;
                return (
                  <li
                    key={item.key}
                    className={cn(
                      'flex gap-3 rounded-md border px-3.5 py-2.5',
                      item.isWicket ? 'border-red-200 bg-red-50/60' : item.isBoundary ? 'border-emerald-200 bg-emerald-50/50' : 'border-line bg-white',
                    )}
                  >
                    {item.ballMetric && (
                      <span className={cn('grid h-7 min-w-7 shrink-0 place-items-center rounded-full border px-1.5 text-[11px] font-bold tabular-nums', metricTone(item))}>
                        {item.ballMetric}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className={cn('text-sm leading-relaxed', item.isWicket ? 'font-semibold text-red-900' : 'text-slate-700')}>
                        {upgraded ? upgraded.text : item.text}
                      </p>
                      <div className="mt-1 flex items-center gap-2">
                        {item.over !== null && (
                          <p className="font-mono text-[10px] text-slate-400">
                            {item.over}{item.ball !== null ? `.${item.ball}` : ''}
                          </p>
                        )}
                        {upgraded && (
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase',
                              upgraded.source === 'ai'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-100 text-slate-600',
                            )}
                          >
                            {upgraded.source === 'ai' ? 'AI' : 'Enhanced'}
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </div>

      <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
        <span>Live data: Cricbuzz</span>
        <span aria-hidden>·</span>
        <span>auto-refreshes every 10 seconds</span>
        {payload?.meta.cache === 'stale' && (
          <>
            <span aria-hidden>·</span>
            <span className="text-amber-600">cached score — refreshing in the background</span>
          </>
        )}
        {payload?.meta.cache === 'snapshot' && (
          <>
            <span aria-hidden>·</span>
            <span className="text-amber-600">showing the last saved snapshot</span>
          </>
        )}
      </p>

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={handleAuthenticated}
      />
    </div>
  );
}

function EmptyPanel({ text }: { text: string }) {
  return (
    <div className="rounded-lg border border-dashed border-line bg-white px-4 py-10 text-center">
      <p className="text-sm font-semibold text-slate-700">Nothing here yet</p>
      <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">{text}</p>
    </div>
  );
}
