'use client';

import { useCallback, useRef, useState } from 'react';
import { AlertCircle, Bot, Loader2, Send, Sparkles } from 'lucide-react';
import { ApiClientError, askLiveMatchApi } from '@/lib/api';
import type { LiveAskToolTrace } from '@/lib/portal-types';

interface LiveAskPanelProps {
  matchId: string;
}

interface AskEntry {
  id: number;
  question: string;
  answer?: string;
  tools?: LiveAskToolTrace[];
  mode?: 'single' | 'parallel' | 'compare' | 'llm' | 'refusal';
  latencyMs?: number;
  source?: 'tools' | 'ai' | 'fallback';
  error?: string;
  loading: boolean;
}

const SUGGESTIONS = [
  "What's the score and win probability?",
  'Compare top batters',
  'Compare top bowlers',
  'Next over prediction',
  'Top scorer & recent overs',
  'Venue and toss details',
];

export function LiveAskPanel({ matchId }: LiveAskPanelProps) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState<AskEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);

  const ask = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || busy) return;
      const id = nextId.current++;
      setItems((prev) => [{ id, question: trimmed, loading: true }, ...prev].slice(0, 6));
      setBusy(true);
      setQuestion('');
      try {
        const res = await askLiveMatchApi(matchId, trimmed);
        setItems((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  loading: false,
                  answer: res.answer,
                  tools: res.tools,
                  mode: res.mode,
                  latencyMs: res.latencyMs,
                  source: res.source,
                }
              : item,
          ),
        );
      } catch (err) {
        const message =
          err instanceof ApiClientError
            ? err.message
            : 'Could not reach the live match assistant.';
        setItems((prev) =>
          prev.map((item) => (item.id === id ? { ...item, loading: false, error: message } : item)),
        );
      } finally {
        setBusy(false);
      }
    },
    [busy, matchId],
  );

  return (
    <section aria-label="Ask this live match" className="rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start gap-2.5 border-b border-line pb-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-700 ring-1 ring-line">
          <Bot className="h-4 w-4" aria-hidden />
        </span>
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="text-[15px] font-bold tracking-tight text-ink">Ask this live match</h2>
            <span className="rounded-full border border-red-200 bg-brand-soft px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-brand">
              AI + Parallel Tools
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Grounded in the live Cricbuzz scorecard, commentary, win probability &amp; projection model.
          </p>
        </div>
      </div>

      {items.length > 0 && (
        <div className="mt-3 space-y-2.5" aria-live="polite">
          {items.map((item) => (
            <div key={item.id} className="space-y-1.5">
              <p className="ml-auto w-fit max-w-[90%] rounded-md rounded-br-sm bg-slate-800 px-3 py-1.5 text-xs font-medium text-white">
                {item.question}
              </p>
              <div className="flex items-start gap-2 rounded-md rounded-bl-sm border border-line bg-slate-50 px-3 py-2.5">
                {item.loading ? (
                  <>
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-slate-500" aria-hidden />
                    <p className="text-xs text-slate-500">Running grounded tools &amp; AI…</p>
                  </>
                ) : item.error ? (
                  <>
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" aria-hidden />
                    <p className="text-xs text-red-700">{item.error}</p>
                  </>
                ) : (
                  <>
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="whitespace-pre-line text-xs leading-relaxed text-slate-700">{item.answer}</p>
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {item.mode === 'parallel' && (
                          <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-emerald-700">
                            parallel ×{item.tools?.length ?? 0}
                          </span>
                        )}
                        {item.mode === 'compare' && (
                          <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-amber-800">
                            compare
                          </span>
                        )}
                        {item.source === 'ai' && (
                          <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-sky-700">
                            ai grounded
                          </span>
                        )}
                        {item.tools?.map((t, idx) => (
                          <span
                            key={`${t.tool}-${idx}`}
                            className="rounded border border-line bg-white px-1.5 py-0.5 font-mono text-[9.5px] text-slate-500"
                          >
                            {t.tool} ({t.ms}ms)
                          </span>
                        ))}
                        {typeof item.latencyMs === 'number' && (
                          <span className="ml-auto font-mono text-[9.5px] tabular-nums text-slate-400">
                            {item.latencyMs}ms
                          </span>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={busy}
            onClick={() => void ask(s)}
            className="rounded-full border border-line bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-slate-400 hover:text-ink disabled:opacity-50"
          >
            {s}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
        className="mt-3 flex items-center gap-2 rounded-md border border-line bg-white p-1.5 focus-within:border-slate-400"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={300}
          placeholder="Ask about score, win prob, player stats, comparisons…"
          className="min-w-0 flex-1 bg-transparent px-2.5 py-2 text-sm text-ink placeholder:text-slate-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy || !question.trim()}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-brand px-3.5 text-xs font-semibold text-white hover:bg-brand-dark disabled:opacity-40"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Send className="h-3.5 w-3.5" aria-hidden />}
          Ask
        </button>
      </form>
    </section>
  );
}
