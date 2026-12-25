'use client';

import { useRef, useState } from 'react';
import { AlertCircle, Bot, Loader2, Send, Sparkles } from 'lucide-react';
import { ApiClientError, askMatch } from '@/lib/api';
import { cn } from '@/lib/format';

interface AskPanelProps {
  matchId: string;
}

interface AskItem {
  id: number;
  question: string;
  answer?: string;
  error?: string;
  loading: boolean;
}

const SUGGESTIONS = [
  "What's the current score?",
  'Who is the top scorer?',
  'How many runs in over 3?',
  'What is the target?',
  'Who leads the leaderboard?',
  'What happened in the last 5 balls?',
];

const MAX_QUESTION_LENGTH = 300;

export function AskPanel({ matchId }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState<AskItem[]>([]);
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);

  async function ask(raw: string): Promise<void> {
    const trimmed = raw.trim();
    if (!trimmed || busy) return;
    if (trimmed.length > MAX_QUESTION_LENGTH) return;
    const id = nextId.current++;
    setItems((prev) => [{ id, question: trimmed, loading: true }, ...prev].slice(0, 4));
    setBusy(true);
    setQuestion('');
    try {
      const answer = await askMatch(matchId, trimmed);
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, loading: false, answer } : item)),
      );
    } catch (err) {
      const message =
        err instanceof ApiClientError && err.status !== 0
          ? err.message
          : 'Could not reach the match assistant. Please try again.';
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, loading: false, error: message } : item)),
      );
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void ask(question);
  }

  return (
    <section
      aria-label="Ask the match"
      className="relative overflow-hidden rounded-3xl border border-white/10 bg-white/[0.03] p-4 shadow-xl sm:p-5"
    >
      <div aria-hidden className="pointer-events-none absolute -left-16 -top-20 h-48 w-48 rounded-full bg-violet-500/10 blur-3xl" />

      <div className="relative flex items-start gap-2.5">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-violet-400/15 text-violet-300 ring-1 ring-violet-300/25">
          <Bot className="h-4.5 w-4.5" aria-hidden />
        </span>
        <div>
          <h2 className="text-sm font-bold tracking-tight text-white sm:text-base">Ask the match</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Grounded in this match&apos;s stored data — no invented stats.
          </p>
        </div>
      </div>

      {/* Q&A */}
      {items.length > 0 && (
        <div className="relative mt-4 space-y-2.5" aria-live="polite">
          {items.map((item) => (
            <div key={item.id} className="space-y-1.5">
              <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-white/[0.07] px-3 py-1.5 text-xs font-medium text-slate-200 ring-1 ring-white/10">
                {item.question}
              </p>
              <div className="flex items-start gap-2 rounded-2xl rounded-bl-md bg-violet-400/[0.08] px-3 py-2.5 ring-1 ring-violet-300/20">
                {item.loading ? (
                  <>
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-violet-300" aria-hidden />
                    <p className="text-xs text-slate-300">Checking the scorecard…</p>
                  </>
                ) : item.error ? (
                  <>
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" aria-hidden />
                    <p className="text-xs text-rose-200">{item.error}</p>
                  </>
                ) : (
                  <>
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-300" aria-hidden />
                    <p className="whitespace-pre-line text-xs leading-relaxed text-slate-100">{item.answer}</p>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Suggestion chips */}
      <div className="relative mt-4 flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => void ask(suggestion)}
            disabled={busy}
            className={cn(
              'rounded-full bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-slate-300 ring-1 ring-white/10 transition',
              'hover:bg-violet-400/15 hover:text-violet-100 hover:ring-violet-300/30 disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            {suggestion}
          </button>
        ))}
      </div>

      {/* Composer */}
      <form onSubmit={handleSubmit} className="relative mt-3">
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about this match
        </label>
        <div className="flex items-center gap-2 rounded-2xl bg-black/25 p-1.5 ring-1 ring-white/10 focus-within:ring-violet-300/40">
          <input
            id="ask-input"
            type="text"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={MAX_QUESTION_LENGTH}
            placeholder="Ask about the score, players, overs…"
            autoComplete="off"
            enterKeyHint="send"
            className="min-w-0 flex-1 bg-transparent px-2.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || question.trim().length === 0}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-300 to-fuchsia-300 px-3.5 text-xs font-bold text-slate-950 shadow-lg shadow-violet-500/15 transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Send className="h-3.5 w-3.5" aria-hidden />}
            <span>Ask</span>
          </button>
        </div>
      </form>
    </section>
  );
}
