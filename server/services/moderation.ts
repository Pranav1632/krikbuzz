import { createHash } from 'node:crypto';
import { query } from '../db';
import { getMandatoryLlmProvider } from '../llm/provider';

export type ModerationCategory = 'hate' | 'abuse' | 'threat' | 'sexual' | 'spam';

export interface ModerationVerdict {
  blocked: boolean;
  category: ModerationCategory | null;
  source: 'blocklist' | 'ai' | 'clean';
}

interface BlockRule {
  category: ModerationCategory;
  pattern: RegExp;
}

// Layer 1: deterministic, instant blocklist for obvious abuse. Designed so ordinary
// cricket banter ("terrible shot", "umpire is blind", "we are losing this") passes through.
const BLOCK_RULES: BlockRule[] = [
  {
    category: 'threat',
    pattern:
      /\b(kill\s*(yourself|urself|your ?self)|kys|(?:i('| a)?ll|i\s+will|i'm\s+going\s+to|im\s+going\s+to|i\s+am\s+going\s+to)\s+(kill|hurt|beat|find|stab|shoot)\s+you|hope\s+you\s+(die|burn)|go\s+die|shoot\s+you|stab\s+you|watch\s+your\s+back)\b/i,
  },
  {
    category: 'sexual',
    pattern:
      /\b(rape|raping|raped|molest\w*|sexual(ly)?\s+(harass\w*|assault\w*)|send\s+nudes?|nudes?|child\s*porn\w*)\b/i,
  },
  {
    category: 'hate',
    pattern:
      /\b(nigg(er|a)s?|fagg?ots?|chinks?|kafirs?|madarchod\w*|bhosdi\w*|behenchod\w*|chutiy\w*|gaandu\w*|randi\w*|harami\w*|kutta\w*|kamina\w*|terrorist|paki)\b/i,
  },
  {
    category: 'abuse',
    pattern:
      /\b(idiot|idiots|imbecile|moron|morons|retard\w*|asshole\w*|bastard\w*|bitch\w*|whore\w*|slut\w*|scumbag\w*|motherfucker\w*|fuck\s*(you|off|u)|f+u+c+k+|stfu|shut\s+(the\s+f+u+c+k+\s+)?up)\b/i,
  },
  {
    category: 'abuse',
    pattern:
      /\b(you|u|ur|you're|youre|you\s+are)\s+(are\s+)?(an?\s+)?(?:(?:so|really|very|totally)\s+|such\s+(?:an?\s+)?)?(stupid|dumb|fool|loser|pathetic|trash|garbage|worthless|clown|jerk|disgrace|waste)\b/i,
  },
  {
    category: 'spam',
    pattern: /(https?:\/\/|www\.)\S+|(?:\+?91[-\s]?)?\b[6-9]\d{9}\b|\b[\w.+-]+@[\w-]+\.[a-z]{2,}\b/i,
  },
  {
    category: 'spam',
    pattern:
      /\b(buy\s+now|free\s+iphone|make\s+money|dm\s+me\s+for|telegram\s+link|subscribe\s+to\s+my|check\s+my\s+(profile|bio|channel))\b/i,
  },
];

// Zero-width, bidi-control, soft-hyphen and variation-selector characters used to split words.
const INVISIBLE_CHARS = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;

function normalizeForWords(text: string): string {
  return (
    text
      // Fold full-width/compatibility glyphs (NFKC) and drop invisible characters first so
      // "i\u200Bd\u200Biot" or full-width "ｉｄｉｏｔ" normalise before leetspeak mapping.
      .normalize('NFKC')
      .replace(INVISIBLE_CHARS, '')
      .toLowerCase()
      .replace(/[0@]/g, 'o')
      .replace(/[1!|]/g, 'i')
      .replace(/3/g, 'e')
      .replace(/4/g, 'a')
      .replace(/5/g, 's')
      .replace(/7/g, 't')
      // Collapse single-character obfuscation such as "i.d.i.o.t" / "i_d_i_o_t" into one word.
      .replace(/\b(?:\w[._-])+\w\b/g, (chunk) => chunk.replace(/[._-]/g, ''))
      // Collapse space-separated single letters such as "f u c k" or "i d i o t".
      // Only single spaces are joined, so "k i l l   y o u r s e l f" becomes "kill yourself".
      .replace(/\b(?:[a-z][ \t]){2,}[a-z]\b/g, (chunk) => chunk.replace(/[ \t]/g, ''))
      .replace(/[._-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** Layer-1 moderation verdict. Links/phones/handles are checked on the raw text. */
export function checkBlocklist(text: string): { blocked: boolean; category: ModerationCategory | null } {
  for (const rule of BLOCK_RULES) {
    if (rule.category === 'spam') {
      if (rule.pattern.test(text)) return { blocked: true, category: rule.category };
    } else if (rule.pattern.test(normalizeForWords(text))) {
      return { blocked: true, category: rule.category };
    }
  }
  return { blocked: false, category: null };
}

// Small in-process verdict cache so repeated spam never pays two LLM round-trips.
interface CacheEntry {
  verdict: { blocked: boolean; category: ModerationCategory | null };
  expiresAt: number;
}

const VERDICT_TTL_MS = 60 * 60 * 1000;
const globalForMod = globalThis as unknown as { __kbModCache?: Map<string, CacheEntry> };

function cache(): Map<string, CacheEntry> {
  if (!globalForMod.__kbModCache) globalForMod.__kbModCache = new Map();
  return globalForMod.__kbModCache;
}

function cacheKey(normalized: string): string {
  return createHash('sha256').update(normalized).digest('hex');
}

async function logModerationEvent(
  matchId: string,
  userId: string,
  source: 'blocklist' | 'ai',
  category: string | null,
): Promise<void> {
  try {
    // Audit row only — never store the blocked raw message text.
    await query(
      `INSERT INTO moderation_events (match_id, user_id, source, category) VALUES ($1, $2, $3, $4)`,
      [matchId, userId, source, category],
    );
  } catch (err) {
    console.error('[moderation] failed to write audit event:', err);
  }
}

/**
 * Layered moderation:
 *  1. blocklist (instant, deterministic)
 *  2. LLM JSON classifier (Plan2API) for subtle abuse/hate/threats (cached, 2 s timeout)
 * On LLM timeout/unavailability the clean Layer-1 verdict is the fail-safe.
 */
export async function moderateChatMessage(input: {
  matchId: string;
  userId: string;
  text: string;
}): Promise<ModerationVerdict> {
  const { matchId, userId, text } = input;

  const layer1 = checkBlocklist(text);
  if (layer1.blocked) {
    await logModerationEvent(matchId, userId, 'blocklist', layer1.category);
    return { blocked: true, category: layer1.category, source: 'blocklist' };
  }

  const provider = getMandatoryLlmProvider();
  if (provider.kind === 'plan2api') {
    const normalized = normalizeForWords(text);
    const key = cacheKey(normalized);
    const now = Date.now();
    const cached = cache().get(key);
    if (cached && cached.expiresAt > now) {
      if (cached.verdict.blocked) {
        await logModerationEvent(matchId, userId, 'ai', cached.verdict.category);
      }
      return { blocked: cached.verdict.blocked, category: cached.verdict.category, source: 'ai' };
    }
    try {
      const result = await provider.moderateMessage({ text });
      if (result) {
        const category = result.blocked ? (toCategory(result.category) ?? 'abuse') : null;
        const verdict = { blocked: result.blocked, category };
        cache().set(key, { verdict, expiresAt: now + VERDICT_TTL_MS });
        if (result.blocked) {
          await logModerationEvent(matchId, userId, 'ai', category);
        }
        return { ...verdict, source: 'ai' };
      }
    } catch (err) {
      console.error('[moderation] LLM layer failed, using Layer-1 verdict:', err);
    }
  }

  return { blocked: false, category: null, source: 'clean' };
}

const KNOWN_CATEGORIES: ModerationCategory[] = ['hate', 'abuse', 'threat', 'sexual', 'spam'];

function toCategory(value: string | null): ModerationCategory | null {
  if (!value || value === 'none') return null;
  return (KNOWN_CATEGORIES as string[]).includes(value) ? (value as ModerationCategory) : 'abuse';
}

/** Test helper. */
export function clearModerationCache(): void {
  cache().clear();
}
