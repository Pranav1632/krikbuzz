import type { Bucket, WireBall } from './types';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

export function teamCode(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? name;
  return first.slice(0, 3).toUpperCase();
}

// Static class strings so Tailwind's scanner picks every one up.
const TEAM_TONES = [
  'bg-slate-800 text-white',
  'bg-red-700 text-white',
  'bg-blue-700 text-white',
  'bg-emerald-700 text-white',
  'bg-amber-600 text-white',
  'bg-indigo-700 text-white',
  'bg-teal-700 text-white',
  'bg-rose-700 text-white',
] as const;

/** Stable, colour-coded chip tone for a team name (used for the 3-letter monogram). */
export function teamTone(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return TEAM_TONES[Math.abs(hash) % TEAM_TONES.length];
}

/** Short label for a delivery in the recent-balls strip and feed badges. */
export function ballBadge(ball: Pick<WireBall, 'runs' | 'batRuns' | 'isWicket' | 'extraType' | 'isLegal'>): {
  label: string;
  tone: 'wicket' | 'boundary' | 'six' | 'runs' | 'extra' | 'dot';
  className: string;
} {
  if (ball.isWicket) {
    return { label: 'W', tone: 'wicket', className: 'border-red-600 bg-red-600 text-white' };
  }
  const extra = ball.extraType === 'wide' ? 'wd' : ball.extraType === 'noball' ? 'nb' : ball.extraType === 'bye' ? 'b' : ball.extraType === 'legbye' ? 'lb' : '';
  if (extra) {
    return {
      label: `${ball.runs}${extra}`,
      tone: 'extra',
      className: 'border-amber-300 bg-amber-50 text-amber-800',
    };
  }
  if (ball.batRuns === 6) {
    return { label: '6', tone: 'six', className: 'border-emerald-600 bg-emerald-600 text-white' };
  }
  if (ball.batRuns === 4) {
    return { label: '4', tone: 'boundary', className: 'border-blue-600 bg-blue-600 text-white' };
  }
  if (ball.runs === 0) {
    return { label: '0', tone: 'dot', className: 'border-line bg-white text-slate-400' };
  }
  return {
    label: String(ball.runs),
    tone: 'runs',
    className: 'border-slate-200 bg-slate-100 text-slate-700',
  };
}

export function ballTitle(ball: WireBall): string {
  const overBall = `${ball.over}.${ball.ballInOver}`;
  if (ball.isWicket) return `${overBall} — Wicket! ${ball.dismissed ?? ball.batter} ${ball.wicketType ?? ''} b ${ball.bowler}`;
  if (ball.extraType) return `${overBall} — ${ball.runs} run${ball.runs === 1 ? '' : 's'} (${ball.extraType})`;
  return `${overBall} — ${ball.runs} run${ball.runs === 1 ? '' : 's'} to ${ball.batter}`;
}

export function ballHeadline(ball: WireBall): string {
  if (ball.isWicket) {
    const how = ball.wicketType ? ball.wicketType.toUpperCase() : 'OUT';
    return `WICKET — ${ball.batter} ${how}`;
  }
  if (ball.extraType === 'wide') return `Wide — ${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  if (ball.extraType === 'noball') return `No-ball — ${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  if (ball.extraType === 'legbye') return `Leg bye — ${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  if (ball.extraType === 'bye') return `Bye — ${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  if (ball.batRuns === 6) return 'SIX!';
  if (ball.batRuns === 4) return 'FOUR!';
  if (ball.runs === 0) return 'Dot ball';
  return `${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
}

export interface BucketLook {
  label: string;
  hint: string;
  /** Resting border / hover treatment for the pick button. */
  idle: string;
  /** Selected (locked-in) treatment. */
  selected: string;
  /** Small legend dot colour. */
  dot: string;
  /** Text colour for the bucket label in legends. */
  text: string;
}

export function bucketMeta(bucket: Bucket): BucketLook {
  switch (bucket) {
    case '0-5':
      return {
        label: '0-5',
        hint: 'Quiet over',
        idle: 'border-sky-200 bg-white hover:border-sky-500 hover:bg-sky-50',
        selected: 'border-sky-700 bg-sky-700 text-white',
        dot: 'bg-sky-600',
        text: 'text-sky-700',
      };
    case '6-10':
      return {
        label: '6-10',
        hint: 'Steady runs',
        idle: 'border-emerald-200 bg-white hover:border-emerald-500 hover:bg-emerald-50',
        selected: 'border-emerald-700 bg-emerald-700 text-white',
        dot: 'bg-emerald-600',
        text: 'text-emerald-700',
      };
    default:
      return {
        label: '11+',
        hint: 'Big over',
        idle: 'border-amber-200 bg-white hover:border-amber-500 hover:bg-amber-50',
        selected: 'border-amber-600 bg-amber-600 text-white',
        dot: 'bg-amber-500',
        text: 'text-amber-700',
      };
  }
}

export function bucketTone(bucket: Bucket): string {
  if (bucket === '0-5') return 'border-sky-200 bg-sky-50 text-sky-800';
  if (bucket === '6-10') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  return 'border-amber-200 bg-amber-50 text-amber-800';
}

export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function oversFromBalls(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  return `${Math.floor(safe / 6)}.${safe % 6}`;
}

export function formatAgo(diffMs: number): string {
  const sec = Math.max(0, Math.round(diffMs / 1000));
  if (sec < 10) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Cricbuzz overs are decimals like 17.4 (overs.balls) — render them without losing the .4. */
export function formatOvers(overs: number | string | null | undefined): string {
  if (overs === null || overs === undefined || overs === '') return '';
  if (typeof overs === 'string') return overs;
  return Number.isInteger(overs) ? String(overs) : overs.toFixed(1);
}

function istParts(ms: number): { day: string; month: string; time: string } | null {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  try {
    const day = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric' }).format(date);
    const month = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', month: 'short' }).format(date);
    const time = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(date);
    return { day, month, time };
  } catch {
    return null;
  }
}

/** Deterministic IST label ("27 Dec, 1:45 pm IST") that renders identically on server and client. */
export function formatStartIst(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const parts = istParts(ms);
  if (!parts) return null;
  return `${parts.day} ${parts.month}, ${parts.time.replace(/\s+/g, ' ').toLowerCase()} IST`;
}
