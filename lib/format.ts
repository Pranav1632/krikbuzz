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

/** Short label for a delivery in the recent-balls strip and feed badges. */
export function ballBadge(ball: Pick<WireBall, 'runs' | 'batRuns' | 'isWicket' | 'extraType' | 'isLegal'>): {
  label: string;
  tone: 'wicket' | 'boundary' | 'six' | 'runs' | 'extra' | 'dot';
  className: string;
} {
  if (ball.isWicket) {
    return { label: 'W', tone: 'wicket', className: 'bg-rose-500/90 text-white ring-rose-300/40' };
  }
  const extra = ball.extraType === 'wide' ? 'wd' : ball.extraType === 'noball' ? 'nb' : ball.extraType === 'bye' ? 'b' : ball.extraType === 'legbye' ? 'lb' : '';
  if (extra) {
    return {
      label: `${ball.runs}${extra}`,
      tone: 'extra',
      className: 'bg-amber-400/20 text-amber-200 ring-amber-300/30',
    };
  }
  if (ball.batRuns === 6) {
    return { label: '6', tone: 'six', className: 'bg-fuchsia-500/90 text-white ring-fuchsia-300/40' };
  }
  if (ball.batRuns === 4) {
    return { label: '4', tone: 'boundary', className: 'bg-sky-400/90 text-slate-950 ring-sky-200/50' };
  }
  if (ball.runs === 0) {
    return { label: '0', tone: 'dot', className: 'bg-white/5 text-slate-400 ring-white/10' };
  }
  return {
    label: String(ball.runs),
    tone: 'runs',
    className: 'bg-emerald-400/15 text-emerald-200 ring-emerald-300/30',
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
  if (ball.extraType === 'bye') return `Bye — ${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  if (ball.extraType === 'legbye') return `Leg bye — ${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  if (ball.batRuns === 6) return 'SIX!';
  if (ball.batRuns === 4) return 'FOUR!';
  if (ball.runs === 0) return 'Dot ball';
  return `${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
}

export function bucketMeta(bucket: Bucket): { label: string; hint: string; accent: string; ring: string } {
  switch (bucket) {
    case '0-5':
      return {
        label: '0-5',
        hint: 'Quiet over',
        accent: 'from-sky-400/20 to-sky-500/5 text-sky-200',
        ring: 'ring-sky-300/30 hover:ring-sky-300/70',
      };
    case '6-10':
      return {
        label: '6-10',
        hint: 'Steady runs',
        accent: 'from-emerald-400/20 to-emerald-500/5 text-emerald-200',
        ring: 'ring-emerald-300/30 hover:ring-emerald-300/70',
      };
    default:
      return {
        label: '11+',
        hint: 'Big over',
        accent: 'from-amber-400/20 to-fuchsia-500/10 text-amber-200',
        ring: 'ring-amber-300/30 hover:ring-amber-300/70',
      };
  }
}

export function bucketTone(bucket: Bucket): string {
  if (bucket === '0-5') return 'bg-sky-400/15 text-sky-200 ring-sky-300/30';
  if (bucket === '6-10') return 'bg-emerald-400/15 text-emerald-200 ring-emerald-300/30';
  return 'bg-amber-400/15 text-amber-200 ring-amber-300/30';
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
