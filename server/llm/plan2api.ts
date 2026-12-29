import OpenAI from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type {
  AskRouteInput,
  AskRouteOutput,
  CommentaryInput,
  LiveAskInput,
  LiveCommentaryEnhanceInput,
  LiveCommentaryEnhanceOutput,
  LiveInsightsInput,
  LiveInsightsOutput,
  LlmProvider,
  ModerationInput,
  ModerationOutput,
  NewsAnalysisInput,
  NewsAnalysisOutput,
  NewsDigestInput,
  NewsDigestOutput,
  SummaryInput,
  SummaryOutput,
} from './types';
import { NEWS_CATEGORIES, validateNewsAnalysis } from './news';

export const DEFAULT_PLAN2API_BASE_URL = 'https://api.plan2api.com/v1';
export const DEFAULT_PLAN2API_MODEL = 'gemini/gemini-4-hydrogen-xhigh';
export const DEFAULT_RAPIDROUTER_BASE_URL = 'https://rapidrouter.ai/api/v1';
export const DEFAULT_RAPIDROUTER_MODEL = 'google/gemma-4-31b-it:free';
// Verified live on Rapid Router: google/gemma-4-31b-it:free spends ~175-250 reasoning tokens
// before emitting JSON even when reasoning_effort is omitted or "none", so small max_tokens caps
// (e.g. 60-120) truncate inside reasoning and yield empty content. 1024 leaves clean headroom.
export const DEFAULT_RAPIDROUTER_MIN_MAX_TOKENS = 1024;
export const DEFAULT_RAPIDROUTER_MIN_TIMEOUT_MS = 25_000;
// Outbound API rate limit per provider instance (sliding 60 s window).
// Set to 0 via env (PLAN2API_MAX_RPM / RAPIDROUTER_MAX_RPM) to disable.
export const DEFAULT_MAX_REQUESTS_PER_MINUTE = 3;
export const RATE_LIMIT_WINDOW_MS = 60_000;
// The model name ends in "xhigh", but the gateway accepts `reasoning_effort` per request.
// Measured: a commentary call took ~42 s / ~9,500 reasoning tokens at the gateway default,
// vs ~3 s / ~220 with reasoning_effort=low. Low keeps every call inside the latency budget.
export const DEFAULT_PLAN2API_REASONING_EFFORT = 'low';
// The gateway's free plan allows at most 4 concurrent requests (429 beyond that);
// keep one slot of headroom for calls made outside this provider (e.g. smoke probes).
export const DEFAULT_PLAN2API_MAX_CONCURRENCY = 3;

export type Plan2ApiReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
const REASONING_EFFORTS: readonly Plan2ApiReasoningEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

function parseReasoningEffort(raw: string | undefined): Plan2ApiReasoningEffort | null {
  if (raw === undefined) return DEFAULT_PLAN2API_REASONING_EFFORT;
  const value = raw.trim().toLowerCase();
  // An explicit empty value / "off" / "default" omits the parameter (gateway default).
  if (value === '' || value === 'off' || value === 'default') return null;
  return (REASONING_EFFORTS as readonly string[]).includes(value)
    ? (value as Plan2ApiReasoningEffort)
    : DEFAULT_PLAN2API_REASONING_EFFORT;
}

function parseMaxConcurrency(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_PLAN2API_MAX_CONCURRENCY;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 1) return DEFAULT_PLAN2API_MAX_CONCURRENCY;
  return Math.min(value, 16);
}

function parseMaxRequestsPerMinute(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_MAX_REQUESTS_PER_MINUTE;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_MAX_REQUESTS_PER_MINUTE;
  return Math.min(value, 1000);
}

interface SlotWaiter {
  grant: () => void;
  timer: NodeJS.Timeout;
}

interface JsonCallOptions {
  systemInstruction: string;
  prompt: string;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature?: number;
}

const MODERATION_POLICY = `You are a strict but fair cricket fan-chat moderator.
Block messages that contain: hate speech or slurs, sexual content, threats or incitement to violence,
self-harm encouragement, harassment or personal abuse, doxxing (phone numbers/addresses), or spam/scam links.
ALLOW normal cricket banter and frustration: "what a terrible shot", "umpire is blind", "we are losing this",
"drop the captain", emojis, and strong opinions about the game.
Return JSON: {"blocked": boolean, "category": "hate" | "abuse" | "sexual" | "threat" | "spam" | "none"}.
Only block when the message genuinely violates the policy.`;

const ASK_INTENTS = [
  'current_score',
  'run_rate',
  'target',
  'top_scorer',
  'most_wickets',
  'batter_stats',
  'bowler_stats',
  'recent_balls',
  'over_runs',
  'innings_summary',
  'leaderboard_top',
  'prediction_window',
  'unsupported',
] as const;

function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

/** Chat-completions `content` is normally a string, but some gateways return content parts. */
function extractText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
    return text.length > 0 ? text : null;
  }
  return null;
}

/** Some OpenAI-compatible gateways reject `response_format: json_object` for a given model. */
function isResponseFormatRejection(err: unknown): boolean {
  const status = (err as { status?: unknown })?.status;
  const message = err instanceof Error ? err.message : String(err);
  return status === 400 && /response_format|json_object|json mode/i.test(message);
}

/**
 * Plan2API provider — OpenAI-compatible chat completions gateway.
 *
 *   POST {PLAN2API_BASE_URL}/chat/completions
 *   Authorization: Bearer {PLAN2API_KEY}
 *   model: {PLAN2API_MODEL}  (default "gemini/gemini-4-hydrogen-xhigh")
 *
 * Every call asks for a JSON object (`response_format: json_object`, with a single
 * retry without it if a gateway/model rejects JSON mode), sets `reasoning_effort`
 * (default "low", env PLAN2API_REASONING_EFFORT), waits for one of a small number
 * of in-flight slots (env PLAN2API_MAX_CONCURRENCY, default 3) and has a hard
 * per-call deadline shared with the slot wait; any failure returns null so callers
 * fall back to the deterministic grounded templates and the live feed never waits
 * on the model.
 */
export class Plan2ApiProvider implements LlmProvider {
  readonly kind = 'plan2api' as const;
  readonly label: string;
  readonly baseURL: string;
  readonly model: string;
  readonly reasoningEffort: Plan2ApiReasoningEffort | null;
  readonly maxConcurrency: number;
  readonly maxRequestsPerMinute: number;
  readonly minMaxOutputTokens: number;
  readonly minTimeoutMs: number;
  private readonly client: OpenAI;
  private active = 0;
  private readonly waiters: SlotWaiter[] = [];
  private readonly requestTimestamps: number[] = [];

  constructor(
    apiKey: string,
    opts: {
      label?: string;
      baseURL?: string;
      model?: string;
      reasoningEffort?: string | null;
      maxConcurrency?: number;
      maxRequestsPerMinute?: number;
      minMaxOutputTokens?: number;
      minTimeoutMs?: number;
    } = {},
  ) {
    const baseURL = (opts.baseURL ?? process.env.PLAN2API_BASE_URL ?? DEFAULT_PLAN2API_BASE_URL).trim();
    const model = (opts.model ?? process.env.PLAN2API_MODEL ?? DEFAULT_PLAN2API_MODEL).trim();
    this.label = (opts.label ?? 'plan2api').trim() || 'plan2api';
    this.baseURL = baseURL || DEFAULT_PLAN2API_BASE_URL;
    this.model = model || DEFAULT_PLAN2API_MODEL;
    this.reasoningEffort =
      opts.reasoningEffort !== undefined
        ? parseReasoningEffort(opts.reasoningEffort === null ? '' : String(opts.reasoningEffort))
        : parseReasoningEffort(process.env.PLAN2API_REASONING_EFFORT);
    this.maxConcurrency =
      opts.maxConcurrency !== undefined && Number.isFinite(opts.maxConcurrency)
        ? Math.max(1, Math.min(16, Math.trunc(opts.maxConcurrency)))
        : parseMaxConcurrency(process.env.PLAN2API_MAX_CONCURRENCY);
    this.maxRequestsPerMinute =
      opts.maxRequestsPerMinute !== undefined && Number.isFinite(opts.maxRequestsPerMinute)
        ? Math.max(0, Math.min(1000, Math.trunc(opts.maxRequestsPerMinute)))
        : parseMaxRequestsPerMinute(process.env.PLAN2API_MAX_RPM);
    this.minMaxOutputTokens =
      opts.minMaxOutputTokens !== undefined && Number.isFinite(opts.minMaxOutputTokens)
        ? Math.max(0, Math.trunc(opts.minMaxOutputTokens))
        : 0;
    this.minTimeoutMs =
      opts.minTimeoutMs !== undefined && Number.isFinite(opts.minTimeoutMs)
        ? Math.max(0, Math.trunc(opts.minTimeoutMs))
        : 0;
    this.client = new OpenAI({
      apiKey,
      baseURL: this.baseURL,
      maxRetries: 0, // latency budget is enforced per call below; callers fall back on failure
      timeout: 45_000, // allow generous headroom for non-commentary AI calls
    });
  }

  /** Resolves true once a slot is held; false if none freed up before the deadline. */
  private acquireSlot(timeoutMs: number): Promise<boolean> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const waiter: SlotWaiter = {
        grant: () => {
          clearTimeout(waiter.timer);
          resolve(true);
        },
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          resolve(false);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next) next.grant();
    else this.active -= 1;
  }

  /**
   * Sliding-window outbound rate limiter (default 3 requests / 60 s per provider).
   * Returns false (and skips the network call) once the window is full so callers
   * fall back to secondary provider / deterministic grounded templates.
   */
  private tryConsumeRateLimit(now = Date.now()): boolean {
    if (this.maxRequestsPerMinute === 0) return true;
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    while (this.requestTimestamps.length > 0 && this.requestTimestamps[0] <= cutoff) {
      this.requestTimestamps.shift();
    }
    if (this.requestTimestamps.length >= this.maxRequestsPerMinute) {
      const retrySec = Math.max(
        1,
        Math.ceil((this.requestTimestamps[0] + RATE_LIMIT_WINDOW_MS - now) / 1000),
      );
      console.warn(
        `[${this.label}] rate limit reached (${this.maxRequestsPerMinute}/min); skipping call (retry in ${retrySec}s)`,
      );
      return false;
    }
    this.requestTimestamps.push(now);
    return true;
  }

  private async generateJson<T>(opts: JsonCallOptions): Promise<T | null> {
    if (!this.tryConsumeRateLimit()) return null;
    const startedAt = Date.now();
    const effectiveTimeoutMs = Math.max(opts.timeoutMs, this.minTimeoutMs);
    const maxOutputTokens = Math.max(opts.maxOutputTokens, this.minMaxOutputTokens);
    const acquired = await this.acquireSlot(effectiveTimeoutMs);
    if (!acquired) {
      console.error(
        `[${this.label}] call failed: all ${this.maxConcurrency} slots busy for ${effectiveTimeoutMs} ms`,
      );
      return null;
    }
    const remainingMs = Math.max(1, effectiveTimeoutMs - (Date.now() - startedAt));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    const messages: ChatCompletionMessageParam[] = [
      { role: 'system', content: opts.systemInstruction },
      { role: 'user', content: opts.prompt },
    ];
    const baseParams = {
      model: this.model,
      messages,
      temperature: opts.temperature ?? 0.4,
      max_tokens: maxOutputTokens,
      ...(this.reasoningEffort ? { reasoning_effort: this.reasoningEffort } : {}),
    };
    try {
      let completion;
      try {
        completion = await this.client.chat.completions.create(
          { ...baseParams, response_format: { type: 'json_object' } },
          { signal: controller.signal },
        );
      } catch (err) {
        if (!controller.signal.aborted && isResponseFormatRejection(err)) {
          completion = await this.client.chat.completions.create(baseParams, {
            signal: controller.signal,
          });
        } else {
          throw err;
        }
      }
      const text = extractText(completion.choices?.[0]?.message?.content);
      if (!text) return null;
      return JSON.parse(stripFences(text)) as T;
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        console.error(`[${this.label}] call failed:`, err instanceof Error ? err.message : String(err));
      }
      return null;
    } finally {
      clearTimeout(timer);
      this.releaseSlot();
    }
  }

  async generateCommentary(input: CommentaryInput): Promise<string | null> {
    const { ball } = input;
    const payload = {
      batter: ball.batter,
      nonStriker: ball.nonStriker,
      bowler: ball.bowler,
      innings: ball.innings,
      overDisplay: ball.over + 1,
      ballInOver: ball.ballInOver,
      runs: ball.runs,
      batRuns: ball.batRuns,
      extraRuns: ball.extraRuns,
      extraType: ball.extraType,
      isWicket: ball.isWicket,
      wicketType: ball.wicketType,
      dismissed: ball.dismissed,
      score: ball.score,
    };
    const result = await this.generateJson<{ line?: unknown }>({
      systemInstruction:
        'You write ONE short, vivid cricket commentary line (max 120 characters) for a single delivery. ' +
        'Use ONLY facts present in the JSON payload. Never mention any number, milestone, record, player or stat that is not in the payload. ' +
        'No hashtags, no URLs, no emojis. Return JSON {"line": "..."}.',
      prompt: JSON.stringify(payload),
      timeoutMs: 6_000, // per-ball commentary must stay fast; deterministic line already streamed
      maxOutputTokens: 120,
      temperature: 0.7,
    });
    return typeof result?.line === 'string' ? result.line : null;
  }

  async generateSummary(input: SummaryInput): Promise<SummaryOutput | null> {
    const result = await this.generateJson<{ summary?: unknown; highlights?: unknown }>({
      systemInstruction:
        'You write a concise innings summary and exactly 3 highlight lines for a cricket innings. ' +
        'Use ONLY facts present in the JSON payload. Every number you write must appear in the payload. ' +
        'Never invent players, milestones, records or stats. No URLs, no markdown. ' +
        'Return JSON {"summary": string (max 350 chars), "highlights": [string, string, string]}.',
      prompt: JSON.stringify(input.facts),
      timeoutMs: 35_000, // non-commentary AI: slower reasoning pass is acceptable
      maxOutputTokens: 420,
      temperature: 0.4,
    });
    if (
      !result ||
      typeof result.summary !== 'string' ||
      !Array.isArray(result.highlights) ||
      result.highlights.length !== 3 ||
      !result.highlights.every((item) => typeof item === 'string')
    ) {
      return null;
    }
    return { summary: result.summary, highlights: result.highlights as string[] };
  }

  async moderateMessage(input: ModerationInput): Promise<ModerationOutput | null> {
    const result = await this.generateJson<{ blocked?: unknown; category?: unknown }>({
      systemInstruction: MODERATION_POLICY,
      prompt: JSON.stringify({ message: input.text }),
      timeoutMs: 20_000,
      maxOutputTokens: 60,
      temperature: 0,
    });
    if (!result || typeof result.blocked !== 'boolean') return null;
    return {
      blocked: result.blocked,
      category: typeof result.category === 'string' ? result.category : null,
    };
  }

  async classifyAsk(input: AskRouteInput): Promise<AskRouteOutput | null> {
    const result = await this.generateJson<{
      intent?: unknown;
      answerable?: unknown;
      batter?: unknown;
      bowler?: unknown;
      over?: unknown;
      innings?: unknown;
    }>({
      systemInstruction:
        'You route a cricket fan question to one whitelisted intent for THIS match only. ' +
        `Allowed intents: ${ASK_INTENTS.join(', ')}. ` +
        'If the question is not about stored match facts (future predictions, other matches, real-world trivia, opinions), use intent "unsupported" and answerable false. ' +
        'Extract params only if clearly present: batter name, bowler name, over (0-based integer as string), innings (1 or 2 as string). ' +
        'Do NOT answer the question. Return JSON {"intent": string, "answerable": boolean, "batter": string, "bowler": string, "over": string, "innings": string}.',
      prompt: JSON.stringify({ question: input.question, intents: input.intents }),
      timeoutMs: 25_000,
      maxOutputTokens: 120,
      temperature: 0,
    });
    if (!result || typeof result.intent !== 'string' || typeof result.answerable !== 'boolean') {
      return null;
    }
    const params: Record<string, string> = {};
    for (const key of ['batter', 'bowler', 'over', 'innings'] as const) {
      if (typeof result[key] === 'string' && result[key]) params[key] = result[key] as string;
    }
    return { intent: result.intent, answerable: result.answerable, params };
  }

  async analyzeNews(input: NewsAnalysisInput): Promise<NewsAnalysisOutput | null> {
    const result = await this.generateJson<{
      summary?: unknown;
      category?: unknown;
      tags?: unknown;
    }>({
      systemInstruction:
        'You are a cricket news editor. Rewrite the scraped item as a crisp, neutral 1-2 sentence summary ' +
        '(max 200 characters) using ONLY facts present in the JSON payload. No clickbait, no emojis, no hashtags, no URLs. ' +
        `Pick exactly one category from: ${NEWS_CATEGORIES.join(', ')}. ` +
        'Prefer International / IPL / T20 Leagues / Women / Domestic for news about those competitions; use Analysis for features, interviews, opinion and explainers; Other only when nothing fits. ' +
        'Return 2-5 short tags (teams, players, competitions) that appear in the payload. ' +
        'Return JSON {"summary": string, "category": string, "tags": [string]}.',
      prompt: JSON.stringify(input),
      timeoutMs: 30_000,
      maxOutputTokens: 240,
      temperature: 0.2,
    });
    return validateNewsAnalysis(result, input);
  }

  async generateLiveInsights(input: LiveInsightsInput): Promise<LiveInsightsOutput | null> {
    const result = await this.generateJson<{
      summary?: unknown;
      highlights?: unknown;
      tacticalNote?: unknown;
    }>({
      systemInstruction:
        'You are a sharp cricket analyst writing a grounded match briefing for a real live match. ' +
        'Use ONLY facts and numbers present in the JSON payload. Every number you write MUST appear verbatim in the payload. ' +
        'Never invent players, past records, weather, or future scores. No URLs, no markdown, no emojis. ' +
        'Return JSON {"summary": string (max 380 chars), "highlights": [string, string, string] (each max 150 chars), "tacticalNote": string (max 220 chars)}.',
      prompt: JSON.stringify(input.snapshot),
      timeoutMs: 35_000,
      maxOutputTokens: 520,
      temperature: 0.35,
    });
    if (
      !result ||
      typeof result.summary !== 'string' ||
      !Array.isArray(result.highlights) ||
      result.highlights.length !== 3 ||
      !result.highlights.every((h) => typeof h === 'string') ||
      typeof result.tacticalNote !== 'string'
    ) {
      return null;
    }
    return {
      summary: result.summary.trim(),
      highlights: (result.highlights as string[]).map((h) => h.trim()),
      tacticalNote: result.tacticalNote.trim(),
    };
  }

  async answerLiveQuestion(input: LiveAskInput): Promise<string | null> {
    const result = await this.generateJson<{ answer?: unknown }>({
      systemInstruction:
        'You answer a cricket fan question about THIS match using ONLY the JSON match snapshot provided. ' +
        'Every number you write MUST appear verbatim in the JSON snapshot. ' +
        'If the snapshot does not contain the answer (other matches, historical trivia, weather, future certainty), say so plainly without inventing numbers. ' +
        'No URLs, no markdown. Keep it concise (max 380 chars). Return JSON {"answer": string}.',
      prompt: JSON.stringify({ question: input.question, match: input.snapshot }),
      timeoutMs: 30_000,
      maxOutputTokens: 320,
      temperature: 0.1,
    });
    return typeof result?.answer === 'string' && result.answer.trim() ? result.answer.trim() : null;
  }

  async generateNewsDigest(input: NewsDigestInput): Promise<NewsDigestOutput | null> {
    const result = await this.generateJson<{
      summary?: unknown;
      highlights?: unknown;
    }>({
      systemInstruction:
        'You are the chief editor of a cricket news desk. Write a crisp briefing summarising the provided headlines and summaries, ' +
        'plus exactly 3 key takeaway bullets. Use ONLY facts present in the JSON payload. Never invent numbers, matches, or quotes. ' +
        'No URLs, no markdown, no emojis. ' +
        'Return JSON {"summary": string (max 340 chars), "highlights": [string, string, string] (each max 140 chars)}.',
      prompt: JSON.stringify({ category: input.category ?? 'All', stories: input.items }),
      timeoutMs: 30_000,
      maxOutputTokens: 380,
      temperature: 0.3,
    });
    if (
      !result ||
      typeof result.summary !== 'string' ||
      !Array.isArray(result.highlights) ||
      result.highlights.length !== 3 ||
      !result.highlights.every((h) => typeof h === 'string')
    ) {
      return null;
    }
    return {
      summary: result.summary.trim(),
      highlights: (result.highlights as string[]).map((h) => h.trim()),
    };
  }

  async enhanceLiveCommentary(
    input: LiveCommentaryEnhanceInput,
  ): Promise<LiveCommentaryEnhanceOutput | null> {
    const result = await this.generateJson<{ lines?: unknown }>({
      systemInstruction:
        'You are a crisp cricket commentator enhancing real ball-by-ball lines with vivid, punchy tone. ' +
        'For EACH item in the input array, rewrite it into one concise commentary line (max 160 chars) using ONLY facts and numbers present in that item. ' +
        'Do NOT invent any numbers, speeds, milestones, or players. Preserve each exact "key". ' +
        'No URLs, no markdown, no emojis. Return JSON {"lines": [{"key": string, "text": string}]}.',
      prompt: JSON.stringify({ match: input.matchLabel, items: input.lines }),
      timeoutMs: 14_000, // keep commentary snappy
      maxOutputTokens: 480,
      temperature: 0.65,
    });
    if (!result || !Array.isArray(result.lines)) return null;
    const valid: Array<{ key: string; text: string }> = [];
    for (const item of result.lines) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { key?: unknown }).key === 'string' &&
        typeof (item as { text?: unknown }).text === 'string'
      ) {
        valid.push({
          key: (item as { key: string }).key,
          text: (item as { text: string }).text.trim(),
        });
      }
    }
    return valid.length > 0 ? { lines: valid } : null;
  }
}
