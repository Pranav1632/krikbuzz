import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  AskRouteInput,
  AskRouteOutput,
  CommentaryInput,
  LlmProvider,
  ModerationInput,
  ModerationOutput,
  SummaryInput,
  SummaryOutput,
} from './types';

interface JsonCallOptions {
  systemInstruction: string;
  prompt: string;
  schema: Record<string, unknown>;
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

function parseThinkingLevel(raw: string | undefined): ThinkingLevel {
  switch ((raw ?? 'low').trim().toLowerCase()) {
    case 'minimal':
      return ThinkingLevel.MINIMAL;
    case 'medium':
      return ThinkingLevel.MEDIUM;
    case 'high':
      return ThinkingLevel.HIGH;
    case 'xhigh':
      return ThinkingLevel.XHIGH;
    default:
      return ThinkingLevel.LOW;
  }
}

function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Gemini 4 Hydrogen provider (`gemini-4-hydrogen`).
 * - JSON output via responseJsonSchema
 * - low thinking level by default (latency + cost)
 * - hard AbortController timeout on every call; any failure returns null so callers fall back safely
 */
export class GeminiProvider implements LlmProvider {
  readonly kind = 'gemini' as const;
  private readonly client: GoogleGenAI;
  private readonly model: string;
  private readonly thinkingLevel: ThinkingLevel;

  constructor(apiKey: string) {
    this.client = new GoogleGenAI({ apiKey });
    this.model = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
    this.thinkingLevel = parseThinkingLevel(process.env.GEMINI_THINKING_LEVEL);
  }

  private async generateJson<T>(opts: JsonCallOptions): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    try {
      const response = await this.client.models.generateContent({
        model: this.model,
        contents: opts.prompt,
        config: {
          systemInstruction: opts.systemInstruction,
          responseMimeType: 'application/json',
          responseJsonSchema: opts.schema,
          thinkingConfig: { thinkingLevel: this.thinkingLevel },
          maxOutputTokens: opts.maxOutputTokens,
          temperature: opts.temperature ?? 0.4,
          abortSignal: controller.signal,
        },
      });
      const text = response.text;
      if (!text) return null;
      return JSON.parse(stripFences(text)) as T;
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        console.error('[gemini] call failed:', err instanceof Error ? err.message : String(err));
      }
      return null;
    } finally {
      clearTimeout(timer);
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
      schema: {
        type: 'object',
        properties: { line: { type: 'string' } },
        required: ['line'],
      },
      timeoutMs: 6000,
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
      schema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          highlights: { type: 'array', items: { type: 'string' } },
        },
        required: ['summary', 'highlights'],
      },
      timeoutMs: 7000,
      maxOutputTokens: 400,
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
      schema: {
        type: 'object',
        properties: {
          blocked: { type: 'boolean' },
          category: { type: 'string' },
        },
        required: ['blocked', 'category'],
      },
      timeoutMs: 2000,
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
      schema: {
        type: 'object',
        properties: {
          intent: { type: 'string' },
          answerable: { type: 'boolean' },
          batter: { type: 'string' },
          bowler: { type: 'string' },
          over: { type: 'string' },
          innings: { type: 'string' },
        },
        required: ['intent', 'answerable'],
      },
      timeoutMs: 2500,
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
}
