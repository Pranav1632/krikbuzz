'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Loader2,
  Mic,
  Send,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ApiClientError, askMatchDetailed, type AskToolTrace } from '@/lib/api';
import { cn } from '@/lib/format';

interface AskPanelProps {
  matchId: string;
  offline?: boolean;
}

interface AskItem {
  id: number;
  question: string;
  answer?: string;
  tools?: AskToolTrace[];
  mode?: 'single' | 'parallel' | 'compare' | 'llm' | 'refusal';
  latencyMs?: number;
  error?: string;
  loading: boolean;
}

const SUGGESTIONS = [
  "What's the current score?",
  'Compare top batters',
  'Score, top scorer & last wicket',
  'Compare both innings',
  'How many runs in over 3?',
  'Who leads the leaderboard?',
];

const MAX_QUESTION_LENGTH = 300;

// ── Minimal Web Speech API typings (SpeechRecognition is not in every TS DOM lib) ──────────
interface SpeechAlternativeLike {
  transcript: string;
  confidence: number;
}
interface SpeechResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechAlternativeLike;
}
interface SpeechResultEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechResultLike;
  };
}
interface SpeechErrorEventLike extends Event {
  error: string;
  message?: string;
}
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface SpeechWindow extends Window {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

function voiceErrorMessage(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied — allow mic access in your browser to ask by voice.';
    case 'no-speech':
      return "Didn't catch that — tap the mic and try again.";
    case 'audio-capture':
      return 'No microphone was found on this device.';
    case 'network':
      return 'Voice recognition needs a network connection.';
    case 'aborted':
      return '';
    default:
      return 'Voice input hit a snag — please try again or type your question.';
  }
}

export function AskPanel({ matchId, offline = false }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState<AskItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [sttSupported, setSttSupported] = useState(false);
  const [ttsSupported, setTtsSupported] = useState(false);
  const [speakEnabled, setSpeakEnabled] = useState(false);

  const nextId = useRef(1);
  const speechCtorRef = useRef<SpeechRecognitionCtor | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const submittedRef = useRef(false);
  const speakEnabledRef = useRef(false);
  const busyRef = useRef(false);

  useEffect(() => {
    speakEnabledRef.current = speakEnabled;
  }, [speakEnabled]);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  // Feature-detect voice input + speech synthesis on the client only.
  useEffect(() => {
    const w = window as SpeechWindow;
    const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
    speechCtorRef.current = ctor;
    setSttSupported(Boolean(ctor));
    setTtsSupported(
      'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance !== 'undefined',
    );
    return () => {
      try {
        recognitionRef.current?.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, []);

  const speak = useCallback((text: string): void => {
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance === 'undefined') return;
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(text.replace(/\s+/g, ' ').trim());
      utterance.lang = 'en-IN';
      utterance.rate = 1.02;
      utterance.pitch = 1;
      const voices = synth.getVoices();
      const preferred =
        voices.find((voice) => voice.lang === 'en-IN') ??
        voices.find((voice) => voice.lang === 'en_IN') ??
        voices.find((voice) => voice.lang.toLowerCase().startsWith('en'));
      if (preferred) utterance.voice = preferred;
      synth.speak(utterance);
    } catch {
      // speech is a progressive enhancement — never block the answer
    }
  }, []);

  const ask = useCallback(
    async (raw: string): Promise<void> => {
      if (offline) return;
      const trimmed = raw.trim();
      if (!trimmed || busyRef.current) return;
      if (trimmed.length > MAX_QUESTION_LENGTH) return;
      const id = nextId.current++;
      setItems((prev) => [{ id, question: trimmed, loading: true }, ...prev].slice(0, 4));
      busyRef.current = true;
      setBusy(true);
      setQuestion('');
      setVoiceError(null);
      try {
        const res = await askMatchDetailed(matchId, trimmed);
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
                }
              : item,
          ),
        );
        if (speakEnabledRef.current) speak(res.answer);
      } catch (err) {
        const message =
          err instanceof ApiClientError && err.status !== 0
            ? err.message
            : 'Could not reach the match assistant. Please try again.';
        setItems((prev) =>
          prev.map((item) => (item.id === id ? { ...item, loading: false, error: message } : item)),
        );
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [matchId, offline, speak],
  );

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void ask(question);
  }

  function stopListening(): void {
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
  }

  function toggleListening(): void {
    if (offline) return;
    if (listening) {
      stopListening();
      return;
    }
    if (busyRef.current) return;
    const Ctor = speechCtorRef.current;
    if (!Ctor) {
      setVoiceError('Voice input is not supported in this browser — Chrome or Edge work best.');
      return;
    }
    // Only one recognition session at a time.
    try {
      recognitionRef.current?.abort();
    } catch {
      // ignore
    }
    setVoiceError(null);
    submittedRef.current = false;
    const recognition = new Ctor();
    recognition.lang = 'en-IN';
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setListening(true);
    };
    recognition.onresult = (event) => {
      let transcript = '';
      let finalTranscript = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const piece = result[0]?.transcript ?? '';
        transcript += piece;
        if (result.isFinal) finalTranscript += piece;
      }
      const display = (finalTranscript || transcript).trim();
      if (display) setQuestion(display.slice(0, MAX_QUESTION_LENGTH));
      if (finalTranscript.trim() && !submittedRef.current) {
        submittedRef.current = true;
        const toAsk = finalTranscript.trim().slice(0, MAX_QUESTION_LENGTH);
        stopListening();
        void ask(toAsk);
      }
    };
    recognition.onerror = (event) => {
      const message = voiceErrorMessage(event.error);
      if (message) setVoiceError(message);
      setListening(false);
    };
    recognition.onend = () => {
      setListening(false);
      if (recognitionRef.current === recognition) recognitionRef.current = null;
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setVoiceError('Could not start voice input — please try again.');
    }
  }

  return (
    <section aria-label="Ask the match" className="rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-600 ring-1 ring-line">
            <Bot className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-[15px] font-bold tracking-tight text-ink">Ask the match</h2>
              <span className="rounded-full border border-red-200 bg-brand-soft px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-brand">
                Parallel Tools
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Fast grounded tool-calling — compare players, teams, or ask multi-part questions.
            </p>
          </div>
        </div>
        {ttsSupported && (
          <button
            type="button"
            onClick={() => {
              setSpeakEnabled((prev) => {
                const next = !prev;
                if (!next && 'speechSynthesis' in window) window.speechSynthesis.cancel();
                return next;
              });
            }}
            aria-pressed={speakEnabled}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold transition-colors',
              speakEnabled
                ? 'border-slate-700 bg-slate-800 text-white'
                : 'border-line bg-white text-slate-500 hover:border-slate-300 hover:text-ink',
            )}
            title={speakEnabled ? 'Stop reading answers aloud' : 'Read answers aloud'}
            aria-label={speakEnabled ? 'Turn off spoken answers' : 'Read answers aloud'}
          >
            {speakEnabled ? (
              <Volume2 className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <VolumeX className="h-3.5 w-3.5" aria-hidden />
            )}
            <span className="hidden sm:inline">{speakEnabled ? 'Voice on' : 'Speak'}</span>
          </button>
        )}
      </div>

      {/* Q&A */}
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
                    <p className="text-xs text-slate-500">Checking the scorecard…</p>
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
                      {(item.tools && item.tools.length > 0) || typeof item.latencyMs === 'number' ? (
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
                          {item.tools?.map((t, i) => (
                            <span
                              key={`${t.tool}-${i}`}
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
                      ) : null}
                    </div>
                    {ttsSupported && item.answer && (
                      <button
                        type="button"
                        onClick={() => speak(item.answer ?? '')}
                        className="ml-auto grid h-6 w-6 shrink-0 place-items-center rounded-md text-slate-400 transition-colors hover:bg-slate-200 hover:text-ink"
                        title="Read this answer aloud"
                        aria-label="Read this answer aloud"
                      >
                        <Volume2 className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Suggestion chips */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => void ask(suggestion)}
            disabled={busy || offline}
            className="rounded-full border border-line bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-slate-400 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            {suggestion}
          </button>
        ))}
      </div>

      {/* Composer */}
      <form onSubmit={handleSubmit} className="mt-3">
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about this match
        </label>
        <div
          className={cn(
            'flex items-center gap-2 rounded-md border bg-white p-1.5 transition-colors',
            listening ? 'border-red-300' : 'border-line focus-within:border-slate-400',
          )}
        >
          {sttSupported && (
            <button
              type="button"
              onClick={toggleListening}
              disabled={offline || (busy && !listening)}
              aria-pressed={listening}
              aria-label={listening ? 'Stop voice input' : 'Ask by voice'}
              title={
                offline
                  ? 'Voice input is unavailable offline'
                  : listening
                    ? 'Stop listening'
                    : 'Ask by voice (English — India)'
              }
              className={cn(
                'relative grid h-9 w-9 shrink-0 place-items-center rounded-md border transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                listening
                  ? 'border-red-200 bg-red-50 text-red-600'
                  : 'border-line bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-ink',
              )}
            >
              <Mic className="h-4 w-4" aria-hidden />
              {listening && <span className="absolute inset-0 animate-ping rounded-md bg-red-400/15" aria-hidden />}
            </button>
          )}
          <input
            id="ask-input"
            type="text"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={MAX_QUESTION_LENGTH}
            disabled={offline}
            placeholder={
              offline
                ? 'Offline — Ask the match is unavailable'
                : listening
                  ? 'Listening… speak your question'
                  : sttSupported
                    ? 'Ask or tap the mic — score, players, overs…'
                    : 'Ask about the score, players, overs…'
            }
            autoComplete="off"
            enterKeyHint="send"
            className="min-w-0 flex-1 bg-transparent px-2.5 py-2 text-sm text-ink placeholder:text-slate-400 focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={offline || busy || question.trim().length === 0}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-brand px-3.5 text-xs font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Send className="h-3.5 w-3.5" aria-hidden />}
            <span>Ask</span>
          </button>
        </div>
        {(listening || voiceError || offline) && (
          <div className="mt-1.5 flex items-start gap-1.5 px-1 text-[10px] leading-relaxed">
            {listening ? (
              <p role="status" className="flex items-center gap-1.5 text-red-600">
                <span className="relative flex h-1.5 w-1.5" aria-hidden>
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-red-500" />
                </span>
                Listening… speak your question, or tap the mic to stop.
              </p>
            ) : voiceError ? (
              <p role="alert" className="flex items-start gap-1.5 text-amber-700">
                <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                <span>{voiceError}</span>
              </p>
            ) : (
              <p className="text-slate-400">Offline — Ask the match will resume when you reconnect.</p>
            )}
          </div>
        )}
      </form>
    </section>
  );
}
