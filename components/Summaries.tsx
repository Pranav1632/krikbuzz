'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, FileText, Sparkles } from 'lucide-react';
import type { SummaryView } from '@/lib/types';
import { cn } from '@/lib/format';

interface SummariesProps {
  summaries: SummaryView[];
  /** Bumped when a new innings summary arrives over WS. */
  ping: number;
}

export function Summaries({ summaries, ping }: SummariesProps) {
  const [openKey, setOpenKey] = useState<string | null>(null);

  // Auto-expand the newest summary when a fresh one arrives.
  useEffect(() => {
    const latest = summaries[0];
    if (!latest) return;
    if (ping > 0) setOpenKey(`${latest.cycle}:${latest.innings}`);
  }, [ping, summaries]);

  if (summaries.length === 0) {
    return (
      <section aria-label="Innings summaries" className="rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-600 ring-1 ring-line">
            <FileText className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-ink">Innings summaries</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Summary + 3 highlights appear when an innings ends.
            </p>
          </div>
        </div>
        <p className="mt-3 rounded-md border border-dashed border-line px-3.5 py-3 text-xs text-slate-500">
          No innings has finished in this cycle yet. Hang tight — the first summary drops at the innings
          break.
        </p>
      </section>
    );
  }

  const latestKey = `${summaries[0].cycle}:${summaries[0].innings}`;

  return (
    <section aria-label="Innings summaries" className="rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start gap-2.5 border-b border-line pb-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-600 ring-1 ring-line">
          <FileText className="h-4 w-4" aria-hidden />
        </span>
        <div>
          <h2 className="text-[15px] font-bold tracking-tight text-ink">Innings summaries</h2>
          <p className="mt-0.5 text-xs text-slate-500">Every number grounded in the scorecard.</p>
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {summaries.map((item) => {
          const key = `${item.cycle}:${item.innings}`;
          const isLatest = key === latestKey;
          const isOpen = openKey === key || (openKey === null && isLatest);
          return (
            <article
              key={key}
              className={cn(
                'overflow-hidden rounded-md border transition-colors',
                isOpen ? 'border-slate-300 bg-slate-50' : 'border-line bg-white',
              )}
            >
              <button
                type="button"
                onClick={() => setOpenKey(isOpen && openKey !== null ? null : key)}
                aria-expanded={isOpen}
                className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left"
              >
                <span className="flex flex-wrap items-center gap-2 text-xs font-semibold text-ink">
                  <span className="rounded-sm bg-slate-200 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-600">
                    Cycle {item.cycle}
                  </span>
                  Innings {item.innings}
                  {isLatest && (
                    <span className="rounded-sm bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                      New
                    </span>
                  )}
                </span>
                <ChevronDown
                  className={cn('h-4 w-4 shrink-0 text-slate-400 transition-transform', isOpen && 'rotate-180')}
                  aria-hidden
                />
              </button>
              {isOpen && (
                <div className="border-t border-line px-3.5 pb-3.5 pt-3">
                  <p className="text-sm leading-relaxed text-slate-700">{item.summary}</p>
                  {item.highlights.length > 0 && (
                    <ul className="mt-3 space-y-1.5">
                      {item.highlights.map((line, index) => (
                        <li key={index} className="flex items-start gap-2 text-xs leading-relaxed text-slate-600">
                          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
                          <span>{line}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-2.5 text-[10px] uppercase tracking-wider text-slate-400">
                    {item.source === 'ai'
                      ? 'AI commentary · grounding-checked'
                      : 'Deterministic summary · grounded in scorecard'}
                  </p>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
