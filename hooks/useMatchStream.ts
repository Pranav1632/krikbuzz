'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getBallsSince, getChat, getMatchDetail } from '@/lib/api';
import { loadMatchSnapshot, saveMatchSnapshot } from '@/lib/offline';
import type {
  ChatEvent,
  ChatMessage,
  CommentaryEvent,
  HelloEvent,
  MatchDetailPayload,
  MatchSummary,
  PredictionResultEvent,
  PredictionWindowEvent,
  PresenceEvent,
  PongEvent,
  SummaryEvent,
  SummaryView,
  WireBall,
} from '@/lib/types';

export type StreamStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface StreamInitial {
  match: MatchSummary;
  balls: WireBall[];
  chat: ChatMessage[];
  summaries: SummaryView[];
}

type RawMessage = { type?: unknown; [key: string]: unknown };

const MAX_BALLS_IN_MEMORY = 320;
const MAX_CHAT_IN_MEMORY = 120;
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000];
const PING_INTERVAL_MS = 5000;
const FALLBACK_POLL_MS = 4000;

function pickSummary(detail: MatchDetailPayload | MatchSummary): MatchSummary {
  return {
    id: detail.id,
    name: detail.name,
    teams: detail.teams,
    status: detail.status,
    cycle: detail.cycle,
    innings: detail.innings,
    score: detail.score,
    prediction: detail.prediction,
    lastSeq: detail.lastSeq,
    lastBallAt: detail.lastBallAt,
    target: detail.target,
    runsNeeded: detail.runsNeeded,
    ballsRemaining: detail.ballsRemaining,
    requiredRate: detail.requiredRate,
    striker: detail.striker,
    nonStriker: detail.nonStriker,
    bowler: detail.bowler,
    lastWicket: detail.lastWicket,
  };
}

function mergeBalls(prev: WireBall[], incoming: WireBall[]): WireBall[] {
  if (incoming.length === 0) return prev;
  const bySeq = new Map<number, WireBall>();
  for (const ball of prev) bySeq.set(ball.seq, ball);
  let changed = false;
  for (const ball of incoming) {
    if (!bySeq.has(ball.seq)) changed = true;
    bySeq.set(ball.seq, ball);
  }
  if (!changed) return prev;
  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return merged.length > MAX_BALLS_IN_MEMORY ? merged.slice(merged.length - MAX_BALLS_IN_MEMORY) : merged;
}

function mergeChat(prev: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  if (incoming.length === 0) return prev;
  const byId = new Map<number, ChatMessage>();
  for (const message of prev) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  const merged = [...byId.values()].sort((a, b) => a.id - b.id);
  return merged.length > MAX_CHAT_IN_MEMORY ? merged.slice(merged.length - MAX_CHAT_IN_MEMORY) : merged;
}

function mergeSummaries(prev: SummaryView[], incoming: SummaryView[]): SummaryView[] {
  const byKey = new Map<string, SummaryView>();
  for (const item of prev) byKey.set(`${item.cycle}:${item.innings}`, item);
  for (const item of incoming) byKey.set(`${item.cycle}:${item.innings}`, item);
  return [...byKey.values()].sort((a, b) => b.cycle - a.cycle || b.innings - a.innings);
}

function toSummaryViews(detail: MatchDetailPayload): SummaryView[] {
  return (detail.summaries ?? [])
    .filter((item) => typeof item.summary === 'string' && item.summary.length > 0)
    .map((item) => ({
      id: item.id,
      cycle: item.cycle,
      innings: item.innings,
      summary: item.summary as string,
      highlights: Array.isArray(item.highlights) ? item.highlights : [],
      source: item.source ?? null,
      createdAt: item.createdAt ?? null,
    }));
}

/**
 * Owns the live match stream:
 *  - raw WebSocket `/ws?matchId=..&since=<lastSeq>` with automatic reconnect
 *    (backoff 0.5s -> 1s -> 2s -> 5s); the `since` cursor makes the server replay missed balls
 *  - dedupe by `seq` (balls) / `id` (chat) so replay + live can never double-render
 *  - app-level ping every 5s for an RTT latency badge
 *  - REST resync on (re)connect, on tab focus, and a 4s polling fallback while the socket is down
 */
export function useMatchStream(initial: StreamInitial, matchId: string) {
  const [match, setMatch] = useState<MatchSummary>(initial.match);
  const [balls, setBalls] = useState<WireBall[]>(initial.balls);
  const [chat, setChat] = useState<ChatMessage[]>(initial.chat);
  const [summaries, setSummaries] = useState<SummaryView[]>(initial.summaries);
  const [status, setStatus] = useState<StreamStatus>('connecting');
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [presence, setPresence] = useState<number | null>(null);
  const [lastResult, setLastResult] = useState<PredictionResultEvent | null>(null);
  const [leaderboardVersion, setLeaderboardVersion] = useState(0);
  const [predictionsVersion, setPredictionsVersion] = useState(0);
  const [summaryPing, setSummaryPing] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  const [restoredFromSnapshot, setRestoredFromSnapshot] = useState(false);

  // Highest ball seq received so far (durable cursor for reconnect/replay).
  const sinceRef = useRef<number>(
    Math.max(initial.match.lastSeq ?? 0, ...initial.balls.map((b) => b.seq), 0),
  );

  // ── Offline snapshot: restore on an offline load, mirror on every update ──────────────
  useEffect(() => {
    let cancelled = false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const snapshot = loadMatchSnapshot(matchId);
      if (snapshot) {
        sinceRef.current = Math.max(
          sinceRef.current,
          snapshot.match.lastSeq ?? 0,
          ...snapshot.balls.map((b) => b.seq),
        );
        setMatch(snapshot.match);
        setBalls(snapshot.balls);
        setChat(snapshot.chat);
        setSummaries(snapshot.summaries);
        setRestoredFromSnapshot(true);
        setStatus('offline');
      }
    }
    if (!cancelled) setHydrated(true);
    return () => {
      cancelled = true;
    };
  }, [matchId]);

  useEffect(() => {
    if (!hydrated) return;
    // Debounced mirror of the latest scorecard/feed/chat so an offline reload can render it.
    const timer = setTimeout(() => {
      saveMatchSnapshot(matchId, { match, balls, chat, summaries });
    }, 200);
    return () => clearTimeout(timer);
  }, [hydrated, matchId, match, balls, chat, summaries]);

  const refreshMatch = useCallback(async () => {
    try {
      const res = await getMatchDetail(matchId);
      const fresh = res.match;
      setMatch((prev) => ({ ...prev, ...pickSummary(fresh) }));
      const serverSummaries = toSummaryViews(fresh);
      if (serverSummaries.length > 0) {
        setSummaries((prev) => mergeSummaries(prev, serverSummaries));
      }
    } catch {
      // resync is best-effort; the socket/poller will retry
    }
  }, [matchId]);

  const refreshChat = useCallback(async () => {
    try {
      const serverChat = await getChat(matchId, 80);
      setChat((prev) => mergeChat(prev, serverChat));
    } catch {
      // best effort
    }
  }, [matchId]);

  const applyBall = useCallback((ball: WireBall) => {
    if (typeof ball.seq !== 'number') return;
    if (ball.seq > sinceRef.current) sinceRef.current = ball.seq;
    setBalls((prev) => mergeBalls(prev, [ball]));
    setMatch((prev) => {
      // Ignore a stale replay ball that belongs to an older cycle than what we already show.
      if (ball.cycle < prev.cycle) return prev;
      return {
        ...prev,
        cycle: ball.cycle,
        innings: ball.innings,
        score: ball.score,
        lastSeq: Math.max(prev.lastSeq, ball.seq),
        lastBallAt: ball.createdAt,
      };
    });
  }, []);

  const pushLocalChat = useCallback((message: ChatMessage) => {
    setChat((prev) => mergeChat(prev, [message]));
  }, []);

  const dismissResult = useCallback(() => setLastResult(null), []);

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;
    let gotHello = false;

    const clearTimers = (): void => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      reconnectTimer = null;
      pingTimer = null;
    };

    const clearPing = (): void => {
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = null;
    };

    const scheduleReconnect = (): void => {
      if (disposed || reconnectTimer) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setStatus('offline');
      } else {
        setStatus('reconnecting');
      }
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
      attempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const handleMessage = (raw: string): void => {
      let msg: RawMessage;
      try {
        msg = JSON.parse(raw) as RawMessage;
      } catch {
        return;
      }
      switch (msg.type) {
        case 'hello': {
          const ev = msg as unknown as HelloEvent;
          gotHello = true;
          attempt = 0;
          setStatus('live');
          clearPing();
          pingTimer = setInterval(() => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
            }
          }, PING_INTERVAL_MS);
          // After a reconnect (or on first connect if SSR is slightly stale) resync via REST.
          void refreshMatch();
          if (ev.since > 0) void refreshChat();
          break;
        }
        case 'pong': {
          const ev = msg as unknown as PongEvent;
          if (typeof ev.t === 'number') {
            setLatencyMs(Math.max(0, Date.now() - ev.t));
          }
          break;
        }
        case 'ball': {
          applyBall(msg as unknown as WireBall);
          break;
        }
        case 'prediction_window': {
          const ev = msg as unknown as PredictionWindowEvent;
          setMatch((prev) => ({
            ...prev,
            cycle: ev.cycle,
            prediction: { open: ev.open, innings: ev.innings, over: ev.over, cycle: ev.cycle },
            target: ev.target,
            runsNeeded: ev.runsNeeded,
            ballsRemaining: ev.ballsRemaining,
            requiredRate: ev.requiredRate,
            striker: ev.striker,
            nonStriker: ev.nonStriker,
            bowler: ev.bowler,
            lastWicket: ev.lastWicket,
          }));
          break;
        }
        case 'prediction_result': {
          const ev = msg as unknown as PredictionResultEvent;
          setLastResult({ ...ev, receivedAt: Date.now() });
          setLeaderboardVersion((v) => v + 1);
          setPredictionsVersion((v) => v + 1);
          break;
        }
        case 'leaderboard': {
          setLeaderboardVersion((v) => v + 1);
          break;
        }
        case 'chat': {
          const ev = msg as unknown as ChatEvent;
          if (ev.message && typeof ev.message.id === 'number') {
            setChat((prev) => mergeChat(prev, [ev.message]));
          }
          break;
        }
        case 'innings_summary': {
          const ev = msg as unknown as SummaryEvent;
          const item: SummaryView = {
            cycle: ev.cycle,
            innings: ev.innings,
            summary: ev.summary,
            highlights: Array.isArray(ev.highlights) ? ev.highlights : [],
            source: ev.source ?? null,
            createdAt: new Date().toISOString(),
          };
          setSummaries((prev) => mergeSummaries(prev, [item]));
          setSummaryPing((p) => p + 1);
          break;
        }
        case 'commentary': {
          const ev = msg as unknown as CommentaryEvent;
          setBalls((prev) =>
            prev.map((ball) =>
              ball.seq === ev.seq
                ? { ...ball, commentary: ev.text, commentarySource: ev.source }
                : ball,
            ),
          );
          break;
        }
        case 'cycle': {
          setLastResult(null);
          setLeaderboardVersion((v) => v + 1);
          setPredictionsVersion((v) => v + 1);
          void refreshMatch();
          break;
        }
        case 'presence': {
          const ev = msg as unknown as PresenceEvent;
          if (typeof ev.total === 'number') setPresence(ev.total);
          break;
        }
        default:
          break;
      }
    };

    function connect(): void {
      if (disposed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setStatus('offline');
        scheduleReconnect();
        return;
      }
      gotHello = false;
      if (attempt === 0) setStatus('connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${sinceRef.current}`;
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }
      ws = socket;

      socket.onmessage = (event) => {
        if (disposed) return;
        if (typeof event.data === 'string') handleMessage(event.data);
      };
      socket.onclose = () => {
        if (ws === socket) ws = null;
        clearPing();
        if (disposed) return;
        if (!gotHello) setLatencyMs(null);
        scheduleReconnect();
      };
      socket.onerror = () => {
        // onclose always follows; reconnect is handled there.
      };
    }

    const onOnline = (): void => {
      attempt = 0;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        connect();
      }
    };
    const onOffline = (): void => {
      setStatus('offline');
    };
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') return;
      void refreshMatch();
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        attempt = 0;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        connect();
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);

    connect();

    // Polling fallback while the socket is not open (proxies/firewalls blocking WS).
    fallbackTimer = setInterval(async () => {
      if (disposed) return;
      if (ws && ws.readyState === WebSocket.OPEN) return;
      try {
        const res = await getBallsSince(matchId, sinceRef.current, 200);
        if (disposed) return;
        for (const ball of res.balls) applyBall(ball);
        await refreshMatch();
      } catch {
        // keep waiting for WS reconnect / next poll
      }
    }, FALLBACK_POLL_MS);

    return () => {
      disposed = true;
      clearTimers();
      if (fallbackTimer) clearInterval(fallbackTimer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
    };
  }, [matchId, applyBall, refreshMatch, refreshChat]);

  return {
    match,
    balls,
    chat,
    summaries,
    status,
    latencyMs,
    presence,
    lastResult,
    leaderboardVersion,
    predictionsVersion,
    summaryPing,
    restoredFromSnapshot,
    pushLocalChat,
    dismissResult,
    refreshMatch,
  };
}
