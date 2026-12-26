// Cricbuzz + ESPNcricinfo adapters.
//
// Cricbuzz's public pages are Next.js App Router responses: the match data lives inside
// `self.__next_f.push([1,"..."])` flight chunks. We decode the chunks back into a string and
// pull the JSON objects we need (`matchHeader`, `miniscore`, `commentaryPageData`, `scoreCard`,
// `newsCardsData`) with a small string-aware brace matcher. Pure parse functions are exported
// separately so they can be tested against captured fixtures without hitting the network.
//
// This is deliberately a read-only, low-rate adapter: the poller asks for the live list every
// few seconds and match detail pages only on demand (or on first view). Every request uses a
// browser-like UA and a hard timeout. If Cricbuzz changes its markup the parsers return empty
// data, the caller falls back to the last good snapshot, and the circuit breaker backs off.

import { fetchText } from '../live/cache';

const CB_ORIGIN = 'https://www.cricbuzz.com';
const CB_STATIC = 'https://static.cricbuzz.com';
const ESPN_RSS_URL = 'https://www.espncricinfo.com/rss/content/story/feeds/0.xml';

export type LiveStateGroup = 'live' | 'break' | 'upcoming' | 'completed';

export interface CbTeamRef {
  id: number | null;
  name: string;
  shortName: string;
}

export interface CbInningsScore {
  inningsId: number;
  teamId: number | null;
  teamName: string;
  shortName: string;
  runs: number;
  wickets: number;
  overs: number;
  ballNbr: number | null;
  isDeclared: boolean;
}

export interface CbLiveMatch {
  id: string;
  source: 'cricbuzz';
  sourceId: number;
  seriesId: number | null;
  seriesName: string;
  matchDesc: string;
  matchFormat: string;
  matchType: string;
  state: string;
  stateGroup: LiveStateGroup;
  status: string;
  startDate: number | null;
  endDate: number | null;
  venue: string | null;
  team1: CbTeamRef;
  team2: CbTeamRef;
  scores: CbInningsScore[];
  currentInningsId: number | null;
  updatedAt: number;
}

export interface CbBatter {
  id: number | null;
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  outDesc: string | null;
  isStriker: boolean;
}

export interface CbBowler {
  id: number | null;
  name: string;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
  wides?: number;
  noBalls?: number;
}

export interface CbCommentaryItem {
  key: string;
  type: 'commentary' | 'over-separator' | 'other';
  inningsId: number | null;
  over: number | null;
  ball: number | null;
  ballMetric: string | null;
  text: string;
  timestamp: number;
  isWicket: boolean;
  isBoundary: boolean;
  overSummary?: string | null;
  overRuns?: number | null;
}

export interface CbScorecardInnings {
  inningsId: number;
  teamName: string;
  shortName: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  extras: number;
  extrasDetail: string | null;
  batsmen: CbBatter[];
  bowlers: CbBowler[];
  yetToBat: string[];
}

export interface CbMiniScore {
  inningsId: number;
  batTeamId: number | null;
  batTeamName: string;
  batTeamShortName: string;
  runs: number;
  wickets: number;
  overs: string;
  target: number | null;
  maxOvers: number | null;
  currentRunRate: number | null;
  requiredRunRate: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  striker: CbBatter | null;
  nonStriker: CbBatter | null;
  bowler: CbBowler | null;
  lastWicket: string | null;
  recentOvsStats: string | null;
  partnership: string | null;
}

export interface CbMatchDetail extends CbLiveMatch {
  header: {
    description: string;
    format: string;
    state: string;
    status: string;
    complete: boolean;
    seriesName: string;
    venue: string | null;
    toss: string | null;
    result: string | null;
  };
  miniscore: CbMiniScore | null;
  commentary: CbCommentaryItem[];
  scorecard: CbScorecardInnings[];
  fetchedAt: number;
}

export interface ScrapedNewsItem {
  id: string;
  source: 'cricbuzz' | 'espncricinfo';
  sourceLabel: string;
  title: string;
  url: string;
  imageUrl: string | null;
  excerpt: string;
  context: string | null;
  storyType: string | null;
  publishedAt: string | null;
  publishedLabel: string | null;
}

// ── Flight decoding helpers ───────────────────────────────────────────────────────────────

/** Reassembles Next.js App Router flight chunks (`self.__next_f.push([1,"..."])`) into text. */
export function decodeFlight(html: string): string {
  const chunkRe = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  let output = '';
  let match: RegExpExecArray | null;
  while ((match = chunkRe.exec(html)) !== null) {
    try {
      const decoded = JSON.parse(match[1]) as unknown;
      if (typeof decoded === 'string') output += decoded;
    } catch {
      // Ignore malformed chunks — other chunks still carry usable data.
    }
  }
  return output;
}

/** Parses the JSON object/array that starts at `start` (must point at `{` or `[`). */
export function extractJsonAt(text: string, start: number): unknown | null {
  const open = text[start];
  if (open !== '{' && open !== '[') return null;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1)) as unknown;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Finds every successfully parsed value for `"key": {...}` / `"key": [...]` in a flight string. */
export function extractAllFlightJson(flight: string, key: string): unknown[] {
  const results: unknown[] = [];
  const marker = `"${key}":`;
  let from = 0;
  while (from < flight.length) {
    const idx = flight.indexOf(marker, from);
    if (idx < 0) break;
    from = idx + marker.length;
    let start = from;
    while (start < flight.length && /\s/.test(flight[start])) start += 1;
    if (flight[start] !== '{' && flight[start] !== '[') continue;
    const parsed = extractJsonAt(flight, start);
    if (parsed !== null && parsed !== undefined) results.push(parsed);
  }
  return results;
}

export function extractFlightJson<T = unknown>(flight: string, key: string): T | null {
  const all = extractAllFlightJson(flight, key);
  return all.length > 0 ? (all[0] as T) : null;
}

export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'");
}

export function htmlToText(input: string): string {
  return decodeEntities(String(input ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback;
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function displayOvers(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Cricbuzz already encodes overs as cricket notation (e.g. 16.1 = 16 overs + 1 ball).
    return String(value);
  }
  return str(value, '0');
}

export function stateGroupOf(state: string): LiveStateGroup {
  const s = state.toLowerCase();
  if (s.includes('complete') || s.includes('finished') || s.includes('abandon') || s.includes('cancel')) {
    return 'completed';
  }
  if (s.includes('progress') || s === 'live') return 'live';
  if (
    s.includes('toss') ||
    s.includes('preview') ||
    s.includes('upcoming') ||
    s.includes('scheduled') ||
    s.includes('starts')
  ) {
    return 'upcoming';
  }
  return 'break';
}

/**
 * Cricbuzz uses different shapes for a team depending on the page: the live list has
 * `{ teamId, teamName, teamSName }` while the match header/miniscore use `{ id, name, shortName }`.
 */
function teamFrom(value: unknown, fallbackShort = 'TBC'): CbTeamRef {
  const obj = asRecord(value) ?? {};
  const name = str(obj.name) || str(obj.teamName) || fallbackShort;
  const shortName =
    str(obj.shortName) ||
    str(obj.teamSName) ||
    str(obj.teamShortName) ||
    name.slice(0, 3).toUpperCase() ||
    fallbackShort;
  return {
    id: numOrNull(obj.id ?? obj.teamId),
    name,
    shortName,
  };
}

function venueLabel(value: unknown): string | null {
  const obj = asRecord(value);
  if (!obj) return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
  const name = str(obj.name) || str(obj.ground) || str(obj.venue);
  const city = str(obj.city);
  const parts = [name, city && city.toLowerCase() !== name.toLowerCase() ? city : ''].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

function oversToBalls(overs: string | number): number {
  const raw = typeof overs === 'number' ? String(overs) : overs;
  const [overPart, ballPart] = raw.split('.');
  const completed = Number(overPart);
  const balls = ballPart !== undefined ? Number(ballPart.slice(0, 1)) : 0;
  if (!Number.isFinite(completed)) return 0;
  return Math.max(0, completed * 6 + (Number.isFinite(balls) ? Math.min(5, Math.max(0, balls)) : 0));
}

/** Sorts Cricbuzz's `bat_1..bat_11` / `bowl_1..` keyed maps into batting/bowling order. */
function sortedEntries(data: unknown): Array<[string, unknown]> {
  const obj = asRecord(data);
  if (!obj) return [];
  return Object.entries(obj).sort(([a], [b]) => {
    const na = Number(/(\d+)/.exec(a)?.[1]);
    const nb = Number(/(\d+)/.exec(b)?.[1]);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return a.localeCompare(b);
  });
}

function normalizeScoreEntries(
  matchInfo: Record<string, unknown>,
  matchScore: Record<string, unknown>,
  team1: CbTeamRef,
  team2: CbTeamRef,
): CbInningsScore[] {
  const scores: CbInningsScore[] = [];
  const sides: Array<{ key: 'team1Score' | 'team2Score'; team: CbTeamRef }> = [
    { key: 'team1Score', team: team1 },
    { key: 'team2Score', team: team2 },
  ];
  for (const side of sides) {
    const container = asRecord(matchScore[side.key]);
    if (!container) continue;
    for (const innings of Object.values(container)) {
      const inn = asRecord(innings);
      if (!inn) continue;
      scores.push({
        inningsId: num(inn.inningsId, 1),
        teamId: side.team.id,
        teamName: side.team.name,
        shortName: side.team.shortName,
        runs: num(inn.runs),
        wickets: num(inn.wickets),
        overs: num(inn.overs),
        ballNbr: numOrNull(inn.ballNbr),
        isDeclared: false,
      });
    }
  }
  // Fall back to matchScoreDetails.inningsScoreList when the list only has a summary object.
  const details = asRecord(matchInfo.matchScoreDetails) ?? asRecord(matchScore.matchScoreDetails);
  if (scores.length === 0 && details && Array.isArray(details.inningsScoreList)) {
    for (const raw of details.inningsScoreList) {
      const inn = asRecord(raw);
      if (!inn) continue;
      const teamId = numOrNull(inn.batTeamId);
      const team = teamId === team1.id ? team1 : teamId === team2.id ? team2 : null;
      scores.push({
        inningsId: num(inn.inningsId, scores.length + 1),
        teamId,
        teamName: team?.name ?? str(inn.batTeamName),
        shortName: team?.shortName ?? str(inn.batTeamName),
        runs: num(inn.score ?? inn.runs),
        wickets: num(inn.wickets),
        overs: num(inn.overs),
        ballNbr: numOrNull(inn.ballNbr),
        isDeclared: Boolean(inn.isDeclared),
      });
    }
  }
  return scores.sort((a, b) => a.inningsId - b.inningsId);
}

// ── Live list parser ──────────────────────────────────────────────────────────────────────

function normalizeListMatch(raw: Record<string, unknown>, now: number): CbLiveMatch | null {
  const info = asRecord(raw.matchInfo);
  if (!info) return null;
  const sourceId = numOrNull(info.matchId);
  if (sourceId === null) return null;
  const team1 = teamFrom(info.team1, 'T1');
  const team2 = teamFrom(info.team2, 'T2');
  const matchScore = asRecord(raw.matchScore) ?? {};
  const scores = normalizeScoreEntries(info, matchScore, team1, team2);
  const state = str(info.state) || 'Preview';
  return {
    id: `cb-${sourceId}`,
    source: 'cricbuzz',
    sourceId,
    seriesId: numOrNull(info.seriesId),
    seriesName: str(info.seriesName),
    matchDesc: str(info.matchDesc),
    matchFormat: str(info.matchFormat),
    matchType: str(info.matchType),
    state,
    stateGroup: stateGroupOf(state),
    status: str(info.status) || state,
    startDate: numOrNull(info.startDate),
    endDate: numOrNull(info.endDate),
    venue: venueLabel(info.venueInfo) ?? venueLabel(info.venue),
    team1,
    team2,
    scores,
    currentInningsId: scores.length > 0 ? scores[scores.length - 1].inningsId : null,
    updatedAt: now,
  };
}

/** Extracts current matches from the `/cricket-match/live-scores` page HTML. */
export function parseLiveMatches(html: string, now: number = Date.now()): CbLiveMatch[] {
  const flight = decodeFlight(html);
  if (!flight) return [];
  const byId = new Map<string, CbLiveMatch>();

  const candidate = extractFlightJson<{ typeMatches?: unknown }>(flight, 'currentMatchesList');
  const arrays: unknown[][] = [];
  if (candidate && Array.isArray(candidate.typeMatches)) arrays.push(candidate.typeMatches);

  // Also scan every "matches":[ occurrence (the first list is the live-scores widget).
  const marker = '"matches":[';
  let from = 0;
  while (from < flight.length) {
    const idx = flight.indexOf(marker, from);
    if (idx < 0) break;
    from = idx + marker.length;
    const parsed = extractJsonAt(flight, idx + marker.length - 1);
    if (Array.isArray(parsed)) arrays.push(parsed);
  }

  for (const types of arrays) {
    for (const typeRaw of types) {
      const type = asRecord(typeRaw);
      if (!type || !Array.isArray(type.seriesMatches)) continue;
      for (const smRaw of type.seriesMatches) {
        const sm = asRecord(smRaw);
        if (!sm) continue;
        const wrapper = asRecord(sm.seriesAdWrapper) ?? sm;
        if (!wrapper || !Array.isArray(wrapper.matches)) continue;
        for (const mRaw of wrapper.matches) {
          const m = asRecord(mRaw);
          if (!m || !m.matchInfo) continue;
          const normalized = normalizeListMatch(m, now);
          if (normalized && !byId.has(normalized.id)) byId.set(normalized.id, normalized);
        }
      }
    }
  }
  return [...byId.values()];
}

// ── Match centre parser (scores + commentary page) ────────────────────────────────────────

/**
 * Resolves which side an innings-score row belongs to. Cricbuzz sometimes includes `batTeamId`
 * and sometimes only `batTeamName`, so match on id first and fall back to the team name/short
 * name before deriving a code from the name.
 */
function resolveTeam(
  inn: Record<string, unknown>,
  team1: CbTeamRef,
  team2: CbTeamRef,
): { team: CbTeamRef | null; teamId: number | null } {
  const teamId = numOrNull(inn.batTeamId ?? inn.teamId);
  if (teamId !== null) {
    if (teamId === team1.id) return { team: team1, teamId };
    if (teamId === team2.id) return { team: team2, teamId };
  }
  const name = (str(inn.batTeamName) || str(inn.teamName)).trim().toLowerCase();
  const short = (str(inn.batTeamShortName) || str(inn.batTeamName)).trim().toLowerCase();
  if (name || short) {
    for (const candidate of [team1, team2]) {
      const cName = candidate.name.trim().toLowerCase();
      const cShort = candidate.shortName.trim().toLowerCase();
      if ((name && (name === cName || name === cShort)) || (short && (short === cShort || short === cName))) {
        return { team: candidate, teamId: teamId ?? candidate.id };
      }
    }
  }
  return { team: null, teamId };
}

function scoreEntry(
  inn: Record<string, unknown>,
  team1: CbTeamRef,
  team2: CbTeamRef,
  fallbackInningsId: number,
): CbInningsScore {
  const { team, teamId } = resolveTeam(inn, team1, team2);
  const teamName = team?.name ?? (str(inn.batTeamName) || str(inn.teamName));
  const shortName =
    team?.shortName ||
    str(inn.batTeamShortName) ||
    teamName.slice(0, 3).toUpperCase() ||
    'TBC';
  return {
    inningsId: num(inn.inningsId, fallbackInningsId),
    teamId: teamId ?? team?.id ?? null,
    teamName,
    shortName,
    runs: num(inn.score ?? inn.runs),
    wickets: num(inn.wickets),
    overs: num(inn.overs),
    ballNbr: numOrNull(inn.ballNbr),
    isDeclared: Boolean(inn.isDeclared),
  };
}

function mapBatter(raw: unknown, isStriker = false): CbBatter | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const name = str(obj.name) || str(obj.playerName) || str(obj.batName);
  if (!name) return null;
  return {
    id: numOrNull(obj.id ?? obj.playerId ?? obj.batId),
    name,
    runs: num(obj.runs),
    balls: num(obj.balls),
    fours: num(obj.fours),
    sixes: num(obj.sixes),
    strikeRate: num(obj.strikeRate ?? obj.strike_rate),
    outDesc: str(obj.outDesc) || null,
    isStriker,
  };
}

function mapBowler(raw: unknown): CbBowler | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const name = str(obj.name) || str(obj.playerName) || str(obj.bowlName);
  if (!name) return null;
  return {
    id: numOrNull(obj.id ?? obj.playerId ?? obj.bowlerId),
    name,
    overs: displayOvers(obj.overs),
    maidens: num(obj.maidens),
    runs: num(obj.runs),
    wickets: num(obj.wickets),
    economy: num(obj.economy),
    wides: num(obj.wides),
    noBalls: num(obj.noBalls ?? obj.no_balls),
  };
}

function mapCommentary(cpd: Record<string, unknown> | null): CbCommentaryItem[] {
  if (!cpd) return [];
  const collection = cpd.matchCommentary;
  const values = Array.isArray(collection)
    ? collection
    : collection && typeof collection === 'object'
      ? Object.values(collection as Record<string, unknown>)
      : [];
  const items: CbCommentaryItem[] = [];
  for (const raw of values) {
    const entry = asRecord(raw);
    if (!entry) continue;
    const type = str(entry.commType);
    const timestamp = num(entry.timestamp);
    const key = `${timestamp}:${type || 'item'}:${items.length}`;
    const inningsId = numOrNull(entry.inningsId);
    if (type === 'commentary' || type === 'ball') {
      const text = htmlToText(str(entry.commText));
      if (!text) continue;
      const metricRaw = entry.ballMetric;
      const metric = typeof metricRaw === 'number' ? metricRaw : typeof metricRaw === 'string' && metricRaw !== '$undefined' ? Number(metricRaw) : NaN;
      const hasMetric = Number.isFinite(metric);
      const over = hasMetric ? Math.floor(metric + 1e-9) : null;
      const ball = hasMetric ? Math.round((metric - Math.floor(metric + 1e-9)) * 10) : null;
      const isWicket = /\bout\b/i.test(text) || /\bwicket\b/i.test(text);
      const isBoundary = /^(FOUR|SIX)\b/i.test(text) || /, (FOUR|SIX)\b/i.test(text);
      items.push({
        key,
        type: 'commentary',
        inningsId,
        over,
        ball,
        ballMetric: hasMetric ? metric.toFixed(metric * 10 % 10 === 0 ? 1 : 1) : null,
        text,
        timestamp,
        isWicket,
        isBoundary,
      });
    } else if (type === 'over-separator') {
      const sep = asRecord(entry.overSeparator);
      if (!sep) continue;
      items.push({
        key,
        type: 'over-separator',
        inningsId,
        over: numOrNull(sep.overNumber),
        ball: null,
        ballMetric: null,
        text: `End of over ${num(sep.overNumber)}`,
        timestamp,
        isWicket: false,
        isBoundary: false,
        overSummary: str(sep.overSummary).trim() || null,
        overRuns: numOrNull(sep.overRuns),
      });
    }
  }
  // Newest first (Cricbuzz timestamps ascend with play).
  return items.sort((a, b) => b.timestamp - a.timestamp);
}

function parseHeaderDetail(html: string, now: number): CbMatchDetail | null {
  const flight = decodeFlight(html);
  if (!flight) return null;
  const header = extractFlightJson<Record<string, unknown>>(flight, 'matchHeader');
  if (!header) return null;
  const sourceId = numOrNull(header.matchId);
  if (sourceId === null) return null;
  const team1 = teamFrom(header.team1, 'T1');
  const team2 = teamFrom(header.team2, 'T2');
  const state = str(header.state) || 'Preview';
  const scoreDetails = extractFlightJson<Record<string, unknown>>(flight, 'matchScoreDetails');
  const inningsList =
    Array.isArray(scoreDetails?.inningsScoreList) ? (scoreDetails?.inningsScoreList as unknown[]) : [];
  const scores: CbInningsScore[] = [];
  for (const raw of inningsList) {
    const inn = asRecord(raw);
    if (!inn) continue;
    const row = scoreEntry(inn, team1, team2, scores.length + 1);
    scores.push(row);
  }
  scores.sort((a, b) => a.inningsId - b.inningsId);

  const miniRaw = extractFlightJson<Record<string, unknown>>(flight, 'miniscore');
  const miniDetails = asRecord(miniRaw?.matchScoreDetails);
  const miniInnings = Array.isArray(miniDetails?.inningsScoreList)
    ? (miniDetails?.inningsScoreList as unknown[])
    : [];
  let miniscore: CbMiniScore | null = null;
  if (miniRaw) {
    const inningsId = num(miniRaw.inningsId, scores.length);
    const batTeam = asRecord(miniRaw.batTeam) ?? {};
    const batTeamId = numOrNull(batTeam.teamId ?? batTeam.id);
    const scoreRow = miniscoreRow(miniInnings, inningsId);
    const rowName = (str(scoreRow?.batTeamName) || str(batTeam.teamName) || str(batTeam.teamShortName)).toLowerCase();
    const team =
      batTeamId !== null && batTeamId === team1.id
        ? team1
        : batTeamId !== null && batTeamId === team2.id
          ? team2
          : rowName !== '' && rowName === team1.name.toLowerCase()
            ? team1
            : rowName !== '' && rowName === team2.name.toLowerCase()
              ? team2
              : null;
    const runs = num(scoreRow?.score ?? batTeam.teamScore);
    const wickets = num(scoreRow?.wickets ?? batTeam.teamWkts);
    const overs = displayOvers(scoreRow?.overs ?? miniRaw.overs);
    const format = str(header.matchFormat).toUpperCase();
    const maxOvers = format === 'T20' ? 20 : format === 'ODI' ? 50 : null;
    const striker = mapBatter(miniRaw.batsmanStriker, true);
    const nonStriker = mapBatter(miniRaw.batsmanNonStriker);
    const bowler = mapBowler(miniRaw.bowlerStriker);
    const partnership = asRecord(miniRaw.partnerShip);
    const rawTarget = numOrNull(miniRaw.target);
    const remRuns = numOrNull(miniRaw.remRunsToWin);
    // Cricbuzz's `target` is the total to win (first-innings runs + 1) and is only populated in
    // a chase. In the first innings it is null while `remRunsToWin` is 0, so never derive a
    // target from that 0 — only from an explicit target, or a positive remainder in innings 2+.
    const target =
      rawTarget !== null && rawTarget > 0
        ? rawTarget
        : inningsId >= 2 && remRuns !== null && remRuns > 0
          ? runs + remRuns
          : null;
    miniscore = {
      inningsId,
      batTeamId: team?.id ?? batTeamId,
      batTeamName: team?.name ?? (str(batTeam.teamName) || str(scoreRow?.batTeamName)),
      batTeamShortName: team?.shortName ?? (str(batTeam.teamShortName) || str(scoreRow?.batTeamShortName)),
      runs,
      wickets,
      overs,
      target,
      maxOvers,
      currentRunRate: numOrNull(miniRaw.currentRunRate),
      requiredRunRate: target === null ? null : numOrNull(miniRaw.requiredRunRate),
      runsNeeded: target !== null ? Math.max(0, target - runs) : null,
      ballsRemaining: maxOvers !== null ? Math.max(0, maxOvers * 6 - oversToBalls(overs)) : null,
      striker,
      nonStriker,
      bowler,
      lastWicket: str(miniRaw.lastWicket) || null,
      recentOvsStats: str(miniRaw.recentOvsStats) || null,
      partnership: partnership ? `${num(partnership.runs)} (${num(partnership.balls)}b)` : null,
    };
  }

  const cpd = extractFlightJson<Record<string, unknown>>(flight, 'commentaryPageData');
  const commentary = mapCommentary(cpd);
  // The header carries `venue: {name, city, country}`; some page variants expose a top-level
  // `venueInfo: {ground, city}` instead. Accept both and degrade gracefully.
  const venue =
    venueLabel(header.venue) ??
    (() => {
      const all = extractAllFlightJson(flight, 'venueInfo');
      for (const candidate of all) {
        const label = venueLabel(candidate);
        if (label) return label;
      }
      return null;
    })();
  const toss = asRecord(header.tossResults);

  return {
    id: `cb-${sourceId}`,
    source: 'cricbuzz',
    sourceId,
    seriesId: numOrNull(header.seriesId),
    seriesName: str(header.seriesName),
    matchDesc: str(header.matchDescription),
    matchFormat: str(header.matchFormat),
    matchType: str(header.matchType),
    state,
    stateGroup: stateGroupOf(state),
    status: str(header.status) || str(header.result) || state,
    startDate: numOrNull(header.matchStartTimestamp),
    endDate: numOrNull(header.matchCompleteTimestamp),
    venue,
    team1,
    team2,
    scores,
    currentInningsId:
      miniscore?.inningsId ?? (scores.length > 0 ? scores[scores.length - 1].inningsId : null),
    updatedAt: now,
    header: {
      description: str(header.matchDescription),
      format: str(header.matchFormat),
      state,
      status: str(header.status) || str(header.result) || state,
      complete: Boolean(header.complete),
      seriesName: str(header.seriesName),
      venue,
      toss: toss ? [str(toss.decision), str(toss.tossWinnerName)].filter(Boolean).join(' — ') || null : null,
      result: str(header.result) || null,
    },
    miniscore,
    commentary,
    scorecard: [],
    fetchedAt: now,
  };
}

function miniscoreRow(
  inningsList: unknown[],
  inningsId: number,
): Record<string, unknown> | null {
  for (const raw of inningsList) {
    const row = asRecord(raw);
    if (row && num(row.inningsId) === inningsId) return row;
  }
  return null;
}

/** Parses the match centre page (header, miniscore, innings scores and recent commentary). */
export function parseMatchCentre(html: string, now: number = Date.now()): CbMatchDetail | null {
  return parseHeaderDetail(html, now);
}

/** Parses the scorecard page into per-innings batting/bowling tables. */
export function parseScorecard(html: string): CbScorecardInnings[] {
  const flight = decodeFlight(html);
  if (!flight) return [];
  const candidates = extractAllFlightJson(flight, 'scoreCard').filter(Array.isArray) as unknown[][];
  const array =
    candidates.find(
      (list) =>
        list.length > 0 &&
        list.every((item) => {
          const obj = asRecord(item);
          return Boolean(obj && (obj.batTeamDetails || obj.bowlTeamDetails));
        }),
    ) ?? [];
  const result: CbScorecardInnings[] = [];
  for (const raw of array) {
    const inn = asRecord(raw);
    if (!inn) continue;
    const batTeam = asRecord(inn.batTeamDetails) ?? {};
    const bowlTeam = asRecord(inn.bowlTeamDetails) ?? {};
    const details = asRecord(inn.scoreDetails) ?? {};
    const extras = asRecord(inn.extrasData) ?? {};
    const batsmen: CbBatter[] = [];
    const yetToBat: string[] = [];
    for (const [, rawBat] of sortedEntries(batTeam.batsmenData)) {
      const bat = mapBatter(rawBat);
      if (!bat) continue;
      const dismissed = Boolean(bat.outDesc);
      if (bat.balls > 0 || bat.runs > 0 || dismissed) batsmen.push(bat);
      else yetToBat.push(bat.name);
    }
    const bowlers: CbBowler[] = [];
    for (const [, rawBowl] of sortedEntries(bowlTeam.bowlersData)) {
      const bowl = mapBowler(rawBowl);
      if (bowl) bowlers.push(bowl);
    }
    const extrasTotal = num(extras.total);
    const extraParts: string[] = [];
    if (num(extras.byes) > 0) extraParts.push(`b ${num(extras.byes)}`);
    if (num(extras.legByes) > 0) extraParts.push(`lb ${num(extras.legByes)}`);
    if (num(extras.wides) > 0) extraParts.push(`w ${num(extras.wides)}`);
    if (num(extras.noBalls) > 0) extraParts.push(`nb ${num(extras.noBalls)}`);
    if (num(extras.penalty) > 0) extraParts.push(`p ${num(extras.penalty)}`);
    result.push({
      inningsId: num(inn.inningsId, result.length + 1),
      teamName: str(batTeam.batTeamName),
      shortName: str(batTeam.batTeamShortName) || str(batTeam.batTeamName).slice(0, 3).toUpperCase(),
      runs: num(details.runs),
      wickets: num(details.wickets),
      overs: displayOvers(details.overs),
      runRate: num(details.runRate),
      extras: extrasTotal,
      extrasDetail: extraParts.length > 0 ? `${extraParts.join(', ')} (${extrasTotal})` : extrasTotal > 0 ? String(extrasTotal) : null,
      batsmen,
      bowlers,
      yetToBat,
    });
  }
  return result;
}

/** Merges a parsed scorecard into a parsed match detail (pure helper for tests + fetch). */
export function mergeScorecard(detail: CbMatchDetail, scorecard: CbScorecardInnings[]): CbMatchDetail {
  return { ...detail, scorecard };
}

/** Full match detail payload including the scorecard (header scores page must succeed). */
export function parseMatchDetail(
  scoresHtml: string,
  scorecardHtml: string | null,
  now: number = Date.now(),
): CbMatchDetail | null {
  const detail = parseMatchCentre(scoresHtml, now);
  if (!detail) return null;
  const scorecard = scorecardHtml ? parseScorecard(scorecardHtml) : [];
  return mergeScorecard(detail, scorecard);
}

// ── News parsing ──────────────────────────────────────────────────────────────────────────

const RELATIVE_TIME_RE = /^(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\s+ago$/i;

export function relativeLabelToIso(label: string, now: number = Date.now()): string | null {
  const clean = label.trim();
  if (/^(just now|now|few seconds ago)$/i.test(clean)) return new Date(now).toISOString();
  const rel = RELATIVE_TIME_RE.exec(clean);
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const ms = unit.startsWith('m') ? amount * 60_000 : unit.startsWith('h') ? amount * 3_600_000 : amount * 86_400_000;
    return new Date(now - ms).toISOString();
  }
  const parsed = Date.parse(clean);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

interface CricbuzzNewsCard {
  id?: unknown;
  imageDetails?: { imageId?: unknown; alt?: unknown };
  context?: unknown;
  headline?: unknown;
  intro?: unknown;
  publishedTime?: unknown;
  storyType?: unknown;
}

/** Parses `newsCardsData` cards from one or more Cricbuzz news pages. */
export function parseCricbuzzNews(html: string, now: number = Date.now()): ScrapedNewsItem[] {
  const flight = decodeFlight(html);
  if (!flight) return [];
  const cards = extractAllFlightJson(flight, 'newsCardsData').filter(Array.isArray) as unknown[][];
  const items: ScrapedNewsItem[] = [];
  const seen = new Set<number>();
  for (const list of cards) {
    for (const raw of list) {
      const card = raw as CricbuzzNewsCard;
      const id = numOrNull(card.id);
      const title = htmlToText(str(card.headline));
      if (id === null || !title || seen.has(id)) continue;
      seen.add(id);
      const imageId = str(card.imageDetails?.imageId);
      const alt = str(card.imageDetails?.alt);
      const slug = alt || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
      const publishedLabel = str(card.publishedTime).trim() || null;
      items.push({
        id: `cricbuzz:${id}`,
        source: 'cricbuzz',
        sourceLabel: 'Cricbuzz',
        title,
        url: `${CB_ORIGIN}/cricket-news/${id}/${encodeURIComponent(slug)}`,
        imageUrl: imageId
          ? `${CB_STATIC}/a/img/v1/i1/c${imageId}/${encodeURIComponent(alt || slug)}.jpg?d=high&p=thumb`
          : null,
        excerpt: htmlToText(str(card.intro)),
        context: str(card.context).trim() || null,
        storyType: str(card.storyType).trim() || null,
        publishedAt: publishedLabel ? relativeLabelToIso(publishedLabel, now) : null,
        publishedLabel,
      });
    }
  }
  return items;
}

function hashString(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function stripCdata(value: string): string {
  return value.replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '').trim();
}

function xmlTag(block: string, tag: string): string | null {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i').exec(block);
  return match ? stripCdata(match[1]) : null;
}

/** Parses the ESPNcricinfo stories RSS feed (title, description, cover image, link, pubDate). */
export function parseEspnRss(xml: string, limit = 18): ScrapedNewsItem[] {
  const items: ScrapedNewsItem[] = [];
  const seen = new Set<string>();
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    const title = htmlToText(xmlTag(block, 'title') ?? '');
    if (!title) continue;
    const rawLink = (xmlTag(block, 'url') ?? xmlTag(block, 'link') ?? '').trim();
    if (!/^https?:\/\//i.test(rawLink)) continue;
    const url = rawLink.replace(/\?.*$/, '');
    if (seen.has(url)) continue;
    seen.add(url);
    const description = htmlToText(xmlTag(block, 'description') ?? '');
    const cover = htmlToText(xmlTag(block, 'coverImages') ?? '');
    const mediaMatch = /<media:content[^>]*\burl="([^"]+)"/i.exec(block);
    const imageUrl = mediaMatch?.[1]?.replace(/^http:\/\//i, 'https://') ?? (cover || null);
    const pubRaw = xmlTag(block, 'pubDate');
    const pubParsed = pubRaw ? Date.parse(pubRaw) : NaN;
    const storyId = /-(\d+)\/?$/.exec(url)?.[1];
    items.push({
      id: `espn:${storyId ?? hashString(url)}`,
      source: 'espncricinfo',
      sourceLabel: 'ESPNcricinfo',
      title,
      url,
      imageUrl,
      excerpt: description,
      context: null,
      storyType: null,
      publishedAt: Number.isFinite(pubParsed) ? new Date(pubParsed).toISOString() : null,
      publishedLabel: null,
    });
  }
  return items;
}

// ── Network fetchers ──────────────────────────────────────────────────────────────────────

function timeoutMs(): number {
  const raw = Number(process.env.UPSTREAM_TIMEOUT_MS ?? 8000);
  return Number.isFinite(raw) && raw >= 1000 ? raw : 8000;
}

export async function fetchCricbuzzLive(): Promise<CbLiveMatch[]> {
  const html = await fetchText(`${CB_ORIGIN}/cricket-match/live-scores`, { timeoutMs: timeoutMs() });
  const matches = parseLiveMatches(html);
  if (matches.length === 0) throw new Error('Cricbuzz live page returned no parsable matches');
  return matches;
}

export async function fetchCricbuzzMatch(sourceId: number | string): Promise<CbMatchDetail> {
  const id = encodeURIComponent(String(sourceId));
  const scoresUrl = `${CB_ORIGIN}/live-cricket-scores/${id}`;
  const scorecardUrl = `${CB_ORIGIN}/live-cricket-scorecard/${id}`;
  const [scoresResult, scorecardResult] = await Promise.allSettled([
    fetchText(scoresUrl, { timeoutMs: timeoutMs() }),
    fetchText(scorecardUrl, { timeoutMs: timeoutMs() }),
  ]);
  if (scoresResult.status !== 'fulfilled') {
    throw scoresResult.reason instanceof Error ? scoresResult.reason : new Error('Cricbuzz match page failed');
  }
  const scorecardHtml = scorecardResult.status === 'fulfilled' ? scorecardResult.value : null;
  const detail = parseMatchDetail(scoresResult.value, scorecardHtml);
  if (!detail) {
    if (scorecardResult.status === 'rejected') throw scorecardResult.reason;
    throw new Error('Cricbuzz match page could not be parsed');
  }
  return detail;
}

export async function fetchCricbuzzNews(): Promise<ScrapedNewsItem[]> {
  const urls = [`${CB_ORIGIN}/cricket-news`, `${CB_ORIGIN}/cricket-news/latest-news`];
  const results = await Promise.allSettled(urls.map((url) => fetchText(url, { timeoutMs: timeoutMs() })));
  const items: ScrapedNewsItem[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const item of parseCricbuzzNews(result.value)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  if (items.length === 0) {
    const failure = results.find((result) => result.status === 'rejected');
    throw failure && failure.status === 'rejected' && failure.reason instanceof Error
      ? failure.reason
      : new Error('Cricbuzz news page returned no parsable stories');
  }
  return items;
}

export async function fetchEspnNews(): Promise<ScrapedNewsItem[]> {
  const xml = await fetchText(ESPN_RSS_URL, { timeoutMs: timeoutMs() });
  const items = parseEspnRss(xml);
  if (items.length === 0) throw new Error('ESPNcricinfo RSS returned no parsable stories');
  return items;
}
