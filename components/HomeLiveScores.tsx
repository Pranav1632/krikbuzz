'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Globe2, Heart, RefreshCw } from 'lucide-react';
import { getLiveMatches, getMatchLoves, toggleMatchLoveApi } from '@/lib/api';
import { COUNTRY_OPTIONS, countryAffinityScore, getCountryMeta } from '@/lib/country';
import {
  getPreferredCountry,
  getVisitorId,
  readLovedMatchesCookie,
  readStoredAuthToken,
  setPreferredCountry,
  trackEvent,
  writeLovedMatchesCookie,
} from '@/lib/cookies';
import type { LiveMatch, LiveMatchesResponse, LiveTeamRef } from '@/lib/portal-types';
import { cn, formatOvers, formatStartIst, teamTone } from '@/lib/format';

type ScoreTab = 'all' | 'live' | 'upcoming' | 'completed';

interface HomeLiveScoresProps {
  initial: LiveMatchesResponse | null;
}

const POLL_MS = 8000;

function scoresForTeam(match: LiveMatch, team: LiveTeamRef): string[] {
  const rows = match.scores.filter((row) => {
    if (row.teamId !== null && team.id !== null) return row.teamId === team.id;
    return row.teamName.toLowerCase() === team.name.toLowerCase();
  });
  return rows.map((row) => `${row.runs}/${row.wickets} (${formatOvers(row.overs)})`);
}

function statusTone(group: LiveMatch['stateGroup']): string {
  if (group === 'live') return 'text-brand';
  if (group === 'break') return 'text-amber-700';
  if (group === 'completed') return 'text-emerald-700';
  return 'text-slate-500';
}

function StatePill({ match }: { match: LiveMatch }) {
  if (match.stateGroup === 'live') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-red-200 bg-brand-soft px-2.5 py-0.5 text-[11.5px] font-bold text-brand">
        <span className="kb-pulse h-2 w-2 rounded-full bg-brand" aria-hidden />
        Live
      </span>
    );
  }
  const label =
    match.stateGroup === 'break'
      ? match.state || 'Break'
      : match.stateGroup === 'completed'
        ? match.state === 'Complete' || match.state === 'Completed'
          ? 'Completed'
          : match.state || 'Completed'
        : 'Upcoming';
  return (
    <span
      className={cn(
        'shrink-0 rounded-full border px-2.5 py-0.5 text-[11.5px] font-bold',
        match.stateGroup === 'break'
          ? 'border-amber-200 bg-amber-50 text-amber-800'
          : match.stateGroup === 'completed'
            ? 'border-turf/20 bg-turf-soft text-turf'
            : 'border-line bg-white text-slate-600',
      )}
    >
      {label}
    </span>
  );
}

function MatchRow({
  match,
  loved,
  loveCount,
  isForCountry,
  onToggleLove,
}: {
  match: LiveMatch;
  loved: boolean;
  loveCount: number;
  isForCountry: boolean;
  onToggleLove: (match: LiveMatch) => void;
}) {
  const teams: LiveTeamRef[] = [match.team1, match.team2];
  const startIst = formatStartIst(match.startDate);
  const status = match.status?.trim() || (match.stateGroup === 'upcoming' && startIst ? `Starts ${startIst}` : match.state);
  const matchLabel = `${match.team1.shortName} vs ${match.team2.shortName}`;

  return (
    <li className="relative">
      <Link
        href={`/match/${match.id}`}
        onClick={() =>
          trackEvent({
            eventType: 'match_click',
            matchId: match.id,
            matchLabel,
            path: `/match/${match.id}`,
          })
        }
        className="group block px-4 py-4 transition-colors hover:bg-turf-soft/45 sm:px-5 sm:py-4.5"
        title={match.venue ? `${match.seriesName} · ${match.venue}` : match.seriesName}
      >
        <div className="flex items-center justify-between gap-3">
          <p className="flex min-w-0 items-center gap-2 truncate text-[12.5px] font-medium text-slate-600">
            {isForCountry && (
              <span className="shrink-0 rounded-full bg-turf-soft px-2 py-0.5 text-[11px] font-bold text-turf ring-1 ring-turf/20">
                For you
              </span>
            )}
            <span className="truncate">
              {match.seriesName}
              {match.matchDesc ? ` · ${match.matchDesc}` : ''}
            </span>
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleLove(match);
              }}
              aria-pressed={loved}
              aria-label={loved ? `Remove love for ${matchLabel}` : `Love ${matchLabel}`}
              title={loved ? 'Loved match — click to remove' : 'Love this match'}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[12px] font-semibold transition-colors',
                loved
                  ? 'border-red-200 bg-red-50 text-brand'
                  : 'border-line bg-white text-slate-500 hover:border-red-200 hover:text-brand',
              )}
            >
              <Heart className={cn('h-3.5 w-3.5', loved && 'fill-brand')} aria-hidden />
              {loveCount > 0 && <span className="tabular-nums">{loveCount}</span>}
            </button>
            <StatePill match={match} />
          </div>
        </div>

        <div className="mt-3 space-y-2">
          {teams.map((team) => {
            const lines = scoresForTeam(match, team);
            return (
              <div key={`${match.id}-${team.id ?? team.name}`} className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={cn(
                      'grid h-6 w-11 shrink-0 place-items-center rounded-md text-[11px] font-bold tracking-wide',
                      teamTone(team.name),
                    )}
                  >
                    {team.shortName}
                  </span>
                  <span
                    className={cn(
                      'truncate font-display text-[15.5px]',
                      lines.length > 0 ? 'font-bold text-ink' : 'font-medium text-slate-600',
                    )}
                  >
                    {team.name}
                  </span>
                </div>
                <span className="shrink-0 font-display text-[15.5px] font-bold tabular-nums text-ink">
                  {lines.length > 0 ? lines.join(' & ') : '—'}
                </span>
              </div>
            );
          })}
        </div>

        <div className="mt-3 flex items-center justify-between gap-3">
          <p className={cn('text-[13.5px] font-medium leading-snug', statusTone(match.stateGroup))}>
            {status}
            {match.stateGroup === 'upcoming' && startIst && !match.status?.includes('IST') ? (
              <span className="text-slate-500"> · {startIst}</span>
            ) : null}
          </p>
          <ChevronRight
            className="hidden h-5 w-5 shrink-0 text-slate-300 transition-colors group-hover:text-brand sm:block"
            aria-hidden
          />
        </div>
      </Link>
    </li>
  );
}

function SkeletonRows() {
  return (
    <ul className="divide-y divide-line" aria-label="Loading live scores">
      {[0, 1, 2].map((i) => (
        <li key={i} className="animate-pulse px-4 py-4 sm:px-5">
          <div className="h-2.5 w-40 rounded bg-slate-100" />
          <div className="mt-3 h-3 w-56 rounded bg-slate-100" />
          <div className="mt-2 h-3 w-44 rounded bg-slate-100" />
          <div className="mt-3 h-2.5 w-64 rounded bg-slate-50" />
        </li>
      ))}
    </ul>
  );
}

/**
 * Real live scores from Cricbuzz (via `/api/live/matches`). Server-rendered with an initial
 * snapshot, then polled every 8 s while the tab is visible; the API itself is cache-backed.
 */
export function HomeLiveScores({ initial }: HomeLiveScoresProps) {
  const [data, setData] = useState<LiveMatchesResponse | null>(initial);
  const [tab, setTab] = useState<ScoreTab>('all');
  const [country, setCountry] = useState<string>('ZZ');
  const [loveCounts, setLoveCounts] = useState<Record<string, number>>({});
  const [lovedIds, setLovedIds] = useState<Set<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const aliveRef = useRef(true);
  const requestId = useRef(0);

  useEffect(() => {
    setCountry(getPreferredCountry());
    setLovedIds(readLovedMatchesCookie());
    const token = readStoredAuthToken();
    void getMatchLoves(token)
      .then((res) => {
        if (!aliveRef.current) return;
        setLoveCounts(res.counts);
        if (res.lovedByMe.length > 0) {
          const merged = new Set([...readLovedMatchesCookie(), ...res.lovedByMe]);
          setLovedIds(merged);
        }
        if (getPreferredCountry() === 'ZZ' && res.detectedCountry && res.detectedCountry !== 'ZZ') {
          setCountry(res.detectedCountry);
        }
      })
      .catch(() => undefined);

    const onCountry = (e: Event) => {
      const code = (e as CustomEvent<string>).detail;
      if (typeof code === 'string') setCountry(code);
    };
    window.addEventListener('kb-country-changed', onCountry);
    return () => window.removeEventListener('kb-country-changed', onCountry);
  }, []);

  async function handleToggleLove(match: LiveMatch) {
    const matchLabel = `${match.team1.shortName} vs ${match.team2.shortName}`;
    const wasLoved = lovedIds.has(match.id);
    const nextLoved = new Set(lovedIds);
    if (wasLoved) nextLoved.delete(match.id);
    else nextLoved.add(match.id);
    setLovedIds(nextLoved);
    writeLovedMatchesCookie(nextLoved);
    setLoveCounts((prev) => ({
      ...prev,
      [match.id]: Math.max(0, (prev[match.id] ?? 0) + (wasLoved ? -1 : 1)),
    }));
    try {
      const res = await toggleMatchLoveApi({
        matchId: match.id,
        matchLabel,
        visitorId: getVisitorId(),
        country,
        token: readStoredAuthToken(),
      });
      setLoveCounts((prev) => ({ ...prev, [match.id]: res.count }));
      setLovedIds((prev) => {
        const s = new Set(prev);
        if (res.loved) s.add(match.id);
        else s.delete(match.id);
        writeLovedMatchesCookie(s);
        return s;
      });
    } catch {
      // keep optimistic state if network blips
    }
  }

  const refresh = useCallback(async (quiet = false) => {
    const id = ++requestId.current;
    if (!quiet) setRefreshing(true);
    try {
      const res = await getLiveMatches();
      if (!aliveRef.current || id !== requestId.current) return;
      setData(res);
      setError(null);
    } catch (err) {
      if (!aliveRef.current || id !== requestId.current) return;
      setError(err instanceof Error ? err.message : 'Could not refresh live scores.');
    } finally {
      if (aliveRef.current && id === requestId.current && !quiet) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    if (!initial) void refresh();

    let sseHealthy = false;
    let source: EventSource | null = null;
    const poll = (): void => {
      if (!sseHealthy && document.visibilityState === 'visible') void refresh(true);
    };
    const timer = setInterval(poll, POLL_MS);

    if (typeof EventSource !== 'undefined') {
      try {
        source = new EventSource('/api/live/stream');
        source.addEventListener('open', () => {
          sseHealthy = true;
        });
        source.addEventListener('live', (event) => {
          if (!aliveRef.current) return;
          try {
            const payload = JSON.parse((event as MessageEvent<string>).data) as LiveMatchesResponse;
            if (Array.isArray(payload.matches)) {
              setData((prev) => ({
                matches: payload.matches,
                meta: {
                  ...payload.meta,
                  stats: payload.meta.stats ?? prev?.meta.stats ?? {
                    hits: 0,
                    misses: 0,
                    coalesced: 0,
                    staleServed: 0,
                    errors: 0,
                    upstreamCalls: 0,
                    upstreamErrors: 0,
                    totalUpstreamMs: 0,
                  },
                },
              }));
              setError(null);
              sseHealthy = true;
            }
          } catch {
            // ignore malformed SSE frame; polling fallback covers it
          }
        });
        source.addEventListener('error', () => {
          sseHealthy = false;
        });
      } catch {
        sseHealthy = false;
      }
    }

    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void refresh(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      aliveRef.current = false;
      clearInterval(timer);
      source?.close();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [initial, refresh]);

  const matches = useMemo(() => data?.matches ?? [], [data]);

  const counts = useMemo(
    () => ({
      all: matches.length,
      live: matches.filter((m) => m.stateGroup === 'live' || m.stateGroup === 'break').length,
      upcoming: matches.filter((m) => m.stateGroup === 'upcoming').length,
      completed: matches.filter((m) => m.stateGroup === 'completed').length,
    }),
    [matches],
  );

  const visible = useMemo(() => {
    const filtered =
      tab === 'all'
        ? matches
        : tab === 'live'
          ? matches.filter((m) => m.stateGroup === 'live' || m.stateGroup === 'break')
          : matches.filter((m) => m.stateGroup === tab);
    if (country === 'ZZ') return filtered;
    // Stable sort boosting matches matching the visitor's country to the top.
    return [...filtered].sort((a, b) => {
      const scoreA = countryAffinityScore(`${a.seriesName} ${a.team1.name} ${a.team1.shortName} ${a.team2.name} ${a.team2.shortName}`, country);
      const scoreB = countryAffinityScore(`${b.seriesName} ${b.team1.name} ${b.team1.shortName} ${b.team2.name} ${b.team2.shortName}`, country);
      return scoreB - scoreA;
    });
  }, [country, matches, tab]);

  const activeCountryMeta = getCountryMeta(country);

  const tabs: Array<{ key: ScoreTab; label: string; count: number }> = [
    { key: 'all', label: 'All', count: counts.all },
    { key: 'live', label: 'Live', count: counts.live },
    { key: 'upcoming', label: 'Upcoming', count: counts.upcoming },
    { key: 'completed', label: 'Completed', count: counts.completed },
  ];

  return (
    <section id="live-scores" aria-label="Live cricket scores" className="scroll-mt-20">
      <div className="flex items-center justify-between gap-3 border-b-2 border-ink pb-2.5">
        <h2 className="flex items-center gap-2.5 font-display text-[22px] font-bold tracking-tight text-ink">
          <span className="h-5 w-1.5 rounded-sm bg-brand" aria-hidden />
          Live Scores
        </h2>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-[12.5px] font-semibold text-slate-600 transition-colors hover:border-turf/40 hover:text-turf disabled:opacity-60"
          aria-label="Refresh live scores"
          title="Refresh live scores"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} aria-hidden />
          <span className="hidden sm:inline">Refresh</span>
        </button>
      </div>

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-b border-line">
        <div className="kb-scroll flex items-center gap-1 overflow-x-auto" role="tablist" aria-label="Filter matches">
          {tabs.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => setTab(item.key)}
              className={cn(
                '-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-[14px] font-semibold transition-colors sm:px-3.5',
                tab === item.key
                  ? 'border-brand text-brand'
                  : 'border-transparent text-slate-600 hover:text-ink',
              )}
            >
              {item.label}
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[11.5px] font-bold tabular-nums',
                  tab === item.key ? 'bg-brand-soft text-brand' : 'bg-slate-200/70 text-slate-600',
                )}
              >
                {item.count}
              </span>
            </button>
          ))}
        </div>

        <label className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1.5 text-[12.5px] font-semibold text-slate-700">
          <Globe2 className="h-3.5 w-3.5 text-turf" aria-hidden />
          <span className="sr-only">Country feed preference</span>
          <select
            value={country}
            onChange={(e) => {
              const code = setPreferredCountry(e.target.value);
              setCountry(code);
            }}
            className="bg-transparent text-[12.5px] font-semibold text-ink focus:outline-none"
          >
            <option value="ZZ">Global feed</option>
            {COUNTRY_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.flag} {opt.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="kb-surface mt-4 overflow-hidden border-t-[3px] border-t-brand">
        {error && (
          <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-red-100 bg-red-50 px-4 py-2 text-[12px] text-red-700">
            {data ? 'Showing the last loaded scores — ' : ''}
            {error}
            <button type="button" onClick={() => void refresh()} className="font-semibold underline underline-offset-2">
              Retry
            </button>
          </div>
        )}

        {!data && !error ? (
          <SkeletonRows />
        ) : visible.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm font-semibold text-slate-700">No matches in this view right now</p>
            <p className="mt-1 text-xs text-slate-500">
              {matches.length === 0
                ? 'Live scores refresh automatically every few seconds. Check back shortly or pull to refresh.'
                : 'Try the All tab to see every match on the board.'}
            </p>
          </div>
        ) : (
          <ul className={cn('divide-y divide-line transition-opacity', refreshing && 'opacity-70')}>
            {visible.map((match) => (
              <MatchRow
                key={match.id}
                match={match}
                loved={lovedIds.has(match.id)}
                loveCount={loveCounts[match.id] ?? 0}
                isForCountry={
                  country !== 'ZZ' &&
                  countryAffinityScore(
                    `${match.seriesName} ${match.team1.name} ${match.team1.shortName} ${match.team2.name} ${match.team2.shortName}`,
                    country,
                  ) > 0
                }
                onToggleLove={(m) => void handleToggleLove(m)}
              />
            ))}
          </ul>
        )}
      </div>

      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
        <span>Source: Cricbuzz</span>
        {country !== 'ZZ' && (
          <>
            <span aria-hidden>·</span>
            <span className="font-medium text-slate-500">
              Personalized for {activeCountryMeta.flag} {activeCountryMeta.name}
            </span>
          </>
        )}
        <span aria-hidden>·</span>
        <span>auto-refreshes every few seconds</span>
        {data?.meta.cache === 'snapshot' && (
          <>
            <span aria-hidden>·</span>
            <span className="text-amber-600">showing the last saved snapshot</span>
          </>
        )}
      </p>
    </section>
  );
}
