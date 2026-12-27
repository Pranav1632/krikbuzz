import { getBus } from '../bus';
import { query } from '../db';
import type { InningsFacts } from '../domain/cricket';
import { getMandatoryLlmProvider } from '../llm/provider';
import { fallbackSummary } from '../llm/templates';
import { allowedNumbersForFacts, isGroundedText } from '../llm/validators';

export interface SummaryDTO {
  id: number;
  cycle: number;
  innings: number;
  status: string;
  summary: string | null;
  highlights: string[];
  facts: InningsFacts;
  source: 'ai' | 'fallback' | null;
  createdAt: string;
  updatedAt: string;
}

interface SummaryRow {
  id: number | string;
  cycle: number;
  innings: number;
  status: string;
  summary: string | null;
  highlights: string[] | null;
  facts: InningsFacts;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: SummaryRow): SummaryDTO {
  const facts = row.facts ?? ({} as InningsFacts);
  const highlights = Array.isArray(row.highlights) ? row.highlights : [];
  const source = (facts as { summarySource?: 'ai' | 'fallback' }).summarySource ?? null;
  return {
    id: Number(row.id),
    cycle: Number(row.cycle),
    innings: Number(row.innings),
    status: row.status,
    summary: row.summary,
    highlights,
    facts,
    source,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/** Inserts (or resets) the pending summary row inside the ball transaction. */
export async function createPendingSummaryTx(
  client: { query: (text: string, params?: unknown[]) => Promise<{ rows: Array<{ id: number | string }> }> },
  input: { matchId: string; cycle: number; innings: number; facts: InningsFacts },
): Promise<number> {
  const result = await client.query(
    `INSERT INTO innings_summaries (match_id, cycle, innings, facts, status)
     VALUES ($1, $2, $3, $4::jsonb, 'pending')
     ON CONFLICT (match_id, cycle, innings)
     DO UPDATE SET facts = EXCLUDED.facts, status = 'pending', updated_at = now()
     RETURNING id`,
    [input.matchId, input.cycle, input.innings, JSON.stringify(input.facts)],
  );
  return Number(result.rows[0].id);
}

/**
 * Generates the G2 innings summary + 3 highlights.
 * LLM output must pass grounding validation (all numbers from facts, 3 highlights, length caps);
 * otherwise the deterministic grounded template is stored. Never throws to the caller.
 */
export async function processSummaryJob(input: {
  summaryId: number;
  matchId: string;
  cycle: number;
  innings: number;
  facts: InningsFacts;
}): Promise<void> {
  const { summaryId, matchId, cycle, innings, facts } = input;
  const fallback = fallbackSummary(facts);
  let output = fallback;
  let source: 'ai' | 'fallback' = 'fallback';

  try {
    const provider = getMandatoryLlmProvider();
    if (provider.kind === 'plan2api') {
      const raw = await provider.generateSummary({ facts });
      if (raw) {
        const allowed = allowedNumbersForFacts(facts);
        const summaryOk = isGroundedText(raw.summary, allowed, { maxLength: 380 });
        const highlightsOk =
          raw.highlights.length === 3 &&
          raw.highlights.every((line) => isGroundedText(line, allowed, { maxLength: 160 }));
        if (summaryOk && highlightsOk) {
          output = {
            summary: raw.summary.trim(),
            highlights: raw.highlights.map((line) => line.trim()),
          };
          source = 'ai';
        } else {
          console.warn(`[summary] LLM output rejected by grounding validator (cycle ${cycle}, innings ${innings})`);
        }
      }
    }
  } catch (err) {
    console.error('[summary] LLM step failed, using grounded template:', err);
  }

  try {
    const factsWithSource = { ...facts, summarySource: source };
    const updated = await query<SummaryRow>(
      `UPDATE innings_summaries
       SET summary = $2, highlights = $3::jsonb, facts = $4::jsonb, status = 'ready', updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [summaryId, output.summary, JSON.stringify(output.highlights), JSON.stringify(factsWithSource)],
    );
    if ((updated.rowCount ?? 0) === 0) return;
    getBus().publish({
      type: 'innings_summary',
      matchId,
      cycle,
      innings,
      summary: output.summary,
      highlights: output.highlights,
      source,
    });
  } catch (err) {
    console.error('[summary] failed to persist summary:', err);
    await query(
      `UPDATE innings_summaries SET status = 'failed', updated_at = now() WHERE id = $1`,
      [summaryId],
    ).catch(() => undefined);
  }
}

export function enqueueSummaryJob(input: {
  summaryId: number;
  matchId: string;
  cycle: number;
  innings: number;
  facts: InningsFacts;
}): void {
  void processSummaryJob(input).catch((err) => console.error('[summary] job error:', err));
}

export async function listSummaries(matchId: string, limit = 10): Promise<SummaryDTO[]> {
  const result = await query<SummaryRow>(
    `SELECT * FROM innings_summaries
     WHERE match_id = $1 AND status = 'ready'
     ORDER BY cycle DESC, innings DESC, id DESC
     LIMIT $2`,
    [matchId, limit],
  );
  return result.rows.map(mapRow);
}
