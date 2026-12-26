'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, MessageCircle, Send, ShieldAlert } from 'lucide-react';
import { ApiClientError, sendChat } from '@/lib/api';
import type { AuthState, ChatMessage } from '@/lib/types';
import { cn, initials } from '@/lib/format';
import { TimeAgo } from './TimeAgo';

interface ChatPanelProps {
  matchId: string;
  messages: ChatMessage[];
  auth: AuthState | null;
  offline?: boolean;
  onNeedAuth: () => void;
  onLocalMessage: (message: ChatMessage) => void;
}

const MAX_LENGTH = 300;

export function ChatPanel({ matchId, messages, auth, offline = false, onNeedAuth, onLocalMessage }: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Tick the cooldown display while a rate-limit countdown is active.
  useEffect(() => {
    if (cooldownUntil === null) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= cooldownUntil) {
        setCooldownUntil(null);
        setError((prev) => (prev && /slow down|too fast/i.test(prev) ? null : prev));
      }
    }, 250);
    return () => clearInterval(timer);
  }, [cooldownUntil]);

  const cooldownSeconds = cooldownUntil ? Math.max(0, Math.ceil((cooldownUntil - nowMs) / 1000)) : 0;
  const cooling = cooldownSeconds > 0;

  // Auto-scroll to the newest message.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (offline) return;
    if (!auth) {
      onNeedAuth();
      return;
    }
    if (sending || cooling) return;
    const trimmed = text.trim().replace(/\s+/g, ' ');
    if (!trimmed) {
      setError('Type a message first.');
      return;
    }
    if (trimmed.length > MAX_LENGTH) {
      setError(`Keep it under ${MAX_LENGTH} characters.`);
      return;
    }

    setSending(true);
    setError(null);
    try {
      const message = await sendChat(matchId, auth.token, trimmed);
      onLocalMessage(message);
      setText('');
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 429) {
          const retry = err.retryAfterSeconds ?? 10;
          setCooldownUntil(Date.now() + retry * 1000);
          setNowMs(Date.now());
          setError(`Slow down — you can chat again in ${retry}s.`);
        } else if (err.status === 422) {
          setError('Message blocked by moderation. Keep the chat respectful — cricket banter is fine, abuse is not.');
        } else if (err.status === 401) {
          setError('Your session has expired. Sign in again to keep chatting.');
          onNeedAuth();
        } else if (err.status === 400) {
          setError(err.message);
        } else {
          setError('Could not send your message. Please try again.');
        }
      } else {
        setError('Network error — check your connection and try again.');
      }
    } finally {
      setSending(false);
    }
  }

  const ownId = auth?.user.id ?? null;
  const visible = messages.slice(-80);

  return (
    <section aria-label="Live fan chat" className="flex flex-col rounded-lg border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-600 ring-1 ring-line">
            <MessageCircle className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-ink">Fan chat</h2>
            <p className="mt-0.5 text-xs text-slate-500">Live, moderated, 5 messages per 10 seconds.</p>
          </div>
        </div>
        <span className="hidden shrink-0 items-center gap-1 rounded-full border border-line bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-500 sm:inline-flex">
          <ShieldAlert className="h-3 w-3" aria-hidden />
          AI moderated
        </span>
      </div>

      {/* Messages */}
      <div
        ref={listRef}
        className="kb-scroll mt-3 h-64 space-y-3 overflow-y-auto rounded-md border border-line bg-slate-50 p-3 sm:h-72"
        role="log"
        aria-live="polite"
        aria-label="Chat messages"
      >
        {visible.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <MessageCircle className="h-6 w-6 text-slate-300" aria-hidden />
            <p className="mt-2 text-sm font-semibold text-slate-600">No messages yet</p>
            <p className="mt-1 max-w-[220px] text-xs text-slate-400">
              {auth ? 'Be the first to get the crowd going.' : 'Sign in to start the conversation.'}
            </p>
          </div>
        ) : (
          visible.map((message) => {
            const mine = ownId !== null && message.userId === ownId;
            return (
              <div key={message.id} className={cn('flex items-end gap-2', mine && 'flex-row-reverse')}>
                <span
                  className={cn(
                    'grid h-7 w-7 shrink-0 place-items-center rounded-full text-[10px] font-bold',
                    mine ? 'bg-brand text-white' : 'bg-slate-200 text-slate-600',
                  )}
                  aria-hidden
                >
                  {initials(message.name)}
                </span>
                <div
                  className={cn(
                    'max-w-[80%] rounded-md border px-3 py-2',
                    mine ? 'border-red-100 bg-red-50' : 'border-line bg-white',
                  )}
                >
                  <div className={cn('flex items-baseline gap-2', mine && 'flex-row-reverse')}>
                    <span className="text-[11px] font-bold text-slate-700">{mine ? 'You' : message.name}</span>
                    <TimeAgo iso={message.createdAt} className="text-[10px] text-slate-400" />
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-snug text-ink">
                    {message.text}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Error */}
      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <p>{error}</p>
        </div>
      )}

      {/* Composer */}
      {offline ? (
        <p className="mt-3 rounded-md border border-dashed border-line px-4 py-2.5 text-center text-xs text-slate-500">
          Offline — showing saved chat read-only. Reconnect to send messages.
        </p>
      ) : auth ? (
        <form onSubmit={handleSubmit} className="mt-3">
          <label htmlFor="chat-input" className="sr-only">
            Chat message
          </label>
          <div className="flex items-center gap-2 rounded-md border border-line bg-white p-1.5 transition-colors focus-within:border-slate-400">
            <input
              id="chat-input"
              ref={inputRef}
              type="text"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                if (error && !cooling) setError(null);
              }}
              maxLength={MAX_LENGTH + 40}
              placeholder={cooling ? `Slow down — ${cooldownSeconds}s…` : 'Say something to the crowd…'}
              autoComplete="off"
              enterKeyHint="send"
              disabled={sending}
              className="min-w-0 flex-1 bg-transparent px-2 py-2 text-sm text-ink placeholder:text-slate-400 focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || cooling || text.trim().length === 0}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-brand px-3.5 text-xs font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
            >
              {cooling ? (
                <span className="tabular-nums">{cooldownSeconds}s</span>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" aria-hidden />
                  <span>Send</span>
                </>
              )}
            </button>
          </div>
          <div className="mt-1.5 flex items-center justify-between px-1 text-[10px] text-slate-400">
            <span>Chatting as {auth.user.name}</span>
            <span className={cn('tabular-nums', text.length > 260 && 'text-amber-600')}>
              {text.trim().length}/{MAX_LENGTH}
            </span>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={onNeedAuth}
          className="mt-3 h-10 w-full rounded-md border border-line bg-white px-4 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-400 hover:text-ink"
        >
          Sign in to join the chat
        </button>
      )}
    </section>
  );
}
