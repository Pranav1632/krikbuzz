// Raw WebSocket hub: GET /ws?matchId=<id>&since=<seq>  (upgrade handled in server/server.ts)
//
// Delivery guarantees per connection:
//  1. `since` absent  -> since = current last_seq (only future balls)
//     `since=<seq>`   -> replay every retained ball with seq > since, in seq order
//     `since=0`       -> full retained replay
//  2. Client joins the room BEFORE the replay query so live events that happen during
//     replay are buffered (not lost).
//  3. After the DB replay, buffered live events are flushed; balls with seq <= the last
//     replayed seq are dropped, so no ball is ever delivered twice or out of order.
//  4. Slow consumers (> 1 MB buffered) are closed with 1013; clients reconnect with their
//     last seen `since` and replay the gap.
//
// Hardening:
//  - `matchExists` results are cached in memory for 30 s so reconnect storms do not hammer Postgres.
//  - In production (or with WS_CHECK_ORIGIN=true) browser Origins must match PUBLIC_URL or the
//    request Host header; missing Origin is allowed for CLI/test/load clients.
//  - Concurrent connections per client IP are capped (WS_MAX_CONNECTIONS_PER_IP, default 200).
import { parse } from 'node:url';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { INSTANCE_ID } from '../config';
import { getBus, type RealtimeEvent } from '../bus';
import { getBallsSinceAll, getMatchCurrentSeq, matchExists } from '../services/matchService';

const MAX_BUFFERED_BYTES = 1_000_000; // 1 MB -> close 1013
const MAX_REPLAY_BUFFER_EVENTS = 2000;
const HEARTBEAT_MS = 30_000;
const PRESENCE_MS = 2_000;
const MATCH_CACHE_TTL_MS = 30_000;
const MATCH_CACHE_MAX_ENTRIES = 500;
const DEFAULT_MAX_CONNECTIONS_PER_IP = 200;

interface ClientState {
  ws: WebSocket;
  matchId: string;
  ip: string;
  /** While replaying, live events are queued here; null once live. */
  buffer: Array<{ event: RealtimeEvent; payload: string }> | null;
  /** Highest ball seq delivered to this client. */
  lastSentSeq: number;
  alive: boolean;
  cleaned: boolean;
}

export interface WsHubStats {
  connections: number;
  rooms: Array<{ matchId: string; clients: number }>;
}

function logError(context: string, err: unknown): void {
  console.error(`[ws] ${context}:`, err instanceof Error ? err.message : String(err));
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = (process.env[name] ?? '').trim();
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function envFlag(name: string): boolean {
  return (process.env[name] ?? '').trim().toLowerCase() === 'true';
}

function maxConnectionsPerIp(): number {
  return envInt('WS_MAX_CONNECTIONS_PER_IP', DEFAULT_MAX_CONNECTIONS_PER_IP, 1, 100_000);
}

function shouldCheckOrigin(): boolean {
  return process.env.NODE_ENV === 'production' || envFlag('WS_CHECK_ORIGIN');
}

/**
 * Origin policy for browser WebSocket handshakes:
 *  - missing/empty Origin is allowed (CLI clients, verify-live, loadtest)
 *  - Origin matching PUBLIC_URL's origin is allowed
 *  - Origin listed in WS_ALLOW_ORIGINS (comma-separated origins) is allowed
 *  - Origin whose host matches the request Host header is allowed (same-origin)
 */
export function isWsOriginAllowed(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || origin.trim() === '') return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const originHost = parsed.host.toLowerCase();
  const hostHeader = (host ?? '').trim().toLowerCase();
  if (hostHeader && originHost === hostHeader) return true;
  const publicUrl = (process.env.PUBLIC_URL ?? '').trim();
  if (publicUrl) {
    try {
      if (new URL(publicUrl).origin.toLowerCase() === parsed.origin.toLowerCase()) return true;
    } catch {
      // ignore malformed PUBLIC_URL; same-host still applies
    }
  }
  const extraOrigins = (process.env.WS_ALLOW_ORIGINS ?? '').trim();
  if (extraOrigins) {
    for (const candidate of extraOrigins.split(',')) {
      const trimmed = candidate.trim();
      if (!trimmed) continue;
      try {
        if (new URL(trimmed).origin.toLowerCase() === parsed.origin.toLowerCase()) return true;
      } catch {
        // ignore invalid entry
      }
    }
  }
  return false;
}

function clientIpOf(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const firstHop = rawForwarded?.split(',')[0]?.trim();
  const realIp = req.headers['x-real-ip'];
  const rawReal = Array.isArray(realIp) ? realIp[0] : realIp;
  let value = (firstHop || rawReal?.trim() || req.socket.remoteAddress || 'unknown').toLowerCase();
  if (value.startsWith('::ffff:')) value = value.slice(7);
  value = value.replace(/^\[|\]$/g, '').slice(0, 64);
  return value.replace(/[^a-z0-9._-]/g, '_') || 'unknown';
}

export class WsHub {
  private wss: WebSocketServer;
  private rooms = new Map<string, Set<ClientState>>();
  private clients = new Set<ClientState>();
  private ipCounts = new Map<string, number>();
  private matchCache = new Map<string, { exists: boolean; expiresAt: number }>();
  private unsubscribe: (() => void) | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private presenceTimer: NodeJS.Timeout | null = null;
  private started = false;

  constructor() {
    this.wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: 16 * 1024,
      clientTracking: false,
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribe = getBus().subscribe((event) => this.onBusEvent(event));
    this.heartbeatTimer = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
    this.presenceTimer = setInterval(() => this.broadcastPresence(), PRESENCE_MS);
    this.presenceTimer.unref?.();
  }

  clientCount(matchId?: string): number {
    if (matchId) return this.rooms.get(matchId)?.size ?? 0;
    return this.clients.size;
  }

  stats(): WsHubStats {
    return {
      connections: this.clients.size,
      rooms: [...this.rooms.entries()].map(([matchId, set]) => ({
        matchId,
        clients: set.size,
      })),
    };
  }

  /** Test helper: drop cached match-existence entries. */
  clearMatchCache(): void {
    this.matchCache.clear();
  }

  /** Called from server.ts for every HTTP upgrade on pathname `/ws`. */
  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    // 0. Origin allowlist in production (missing Origin allowed for non-browser clients).
    if (shouldCheckOrigin() && !isWsOriginAllowed(req.headers.origin, req.headers.host)) {
      this.rejectHttp(socket, 403, 'Forbidden');
      return;
    }

    const url = parse(req.url ?? '/ws', true);
    const matchIdRaw = url.query.matchId;
    const sinceRaw = url.query.since;
    const matchId = typeof matchIdRaw === 'string' ? matchIdRaw.trim() : '';
    let since: number | null = null;
    let paramError: string | null = null;

    if (!matchId) {
      paramError = 'matchId query parameter is required.';
    } else if (sinceRaw !== undefined) {
      const parsed = Number(Array.isArray(sinceRaw) ? sinceRaw[0] : sinceRaw);
      if (!Number.isInteger(parsed) || parsed < 0) {
        paramError = 'since must be a non-negative integer.';
      } else {
        since = parsed;
      }
    }

    if (paramError) {
      this.upgradeAndReject(socket, req, head, 4400, paramError);
      return;
    }

    // Per-IP concurrent connection cap (reserve a slot before any await so races are bounded).
    const ip = clientIpOf(req);
    const current = this.ipCounts.get(ip) ?? 0;
    if (current >= maxConnectionsPerIp()) {
      this.upgradeAndReject(socket, req, head, 1013, 'Too many connections from this address — try again later.');
      return;
    }
    this.ipCounts.set(ip, current + 1);
    let handedOff = false;
    const releaseReservedSlot = (): void => {
      if (handedOff) return;
      handedOff = true;
      this.releaseIp(ip);
    };
    socket.once('close', releaseReservedSlot);

    // Check match existence before completing the handshake so unknown matches get 4404.
    let exists = false;
    try {
      exists = await this.lookupMatchExists(matchId);
    } catch (err) {
      logError('match lookup failed during upgrade', err);
      socket.removeListener('close', releaseReservedSlot);
      releaseReservedSlot();
      socket.destroy();
      return;
    }
    if (socket.destroyed) {
      socket.removeListener('close', releaseReservedSlot);
      releaseReservedSlot();
      return;
    }
    if (!exists) {
      socket.removeListener('close', releaseReservedSlot);
      releaseReservedSlot();
      this.upgradeAndReject(socket, req, head, 4404, 'Match not found.');
      return;
    }

    try {
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        socket.removeListener('close', releaseReservedSlot);
        handedOff = true;
        this.onConnection(ws, matchId, since, ip);
      });
    } catch (err) {
      logError('upgrade failed', err);
      socket.removeListener('close', releaseReservedSlot);
      releaseReservedSlot();
      socket.destroy();
    }
  }

  /** 30 s in-memory TTL cache for match existence checks during handshakes. */
  private async lookupMatchExists(matchId: string): Promise<boolean> {
    const now = Date.now();
    const cached = this.matchCache.get(matchId);
    if (cached && cached.expiresAt > now) return cached.exists;
    const exists = await matchExists(matchId);
    if (this.matchCache.size >= MATCH_CACHE_MAX_ENTRIES) {
      for (const [key, entry] of this.matchCache) {
        if (entry.expiresAt <= now) this.matchCache.delete(key);
      }
      if (this.matchCache.size >= MATCH_CACHE_MAX_ENTRIES) {
        const oldest = this.matchCache.keys().next().value;
        if (oldest !== undefined) this.matchCache.delete(oldest);
      }
    }
    this.matchCache.set(matchId, { exists, expiresAt: now + MATCH_CACHE_TTL_MS });
    return exists;
  }

  private releaseIp(ip: string): void {
    const current = this.ipCounts.get(ip) ?? 0;
    if (current <= 1) this.ipCounts.delete(ip);
    else this.ipCounts.set(ip, current - 1);
  }

  private rejectHttp(socket: Duplex, status: number, reason: string): void {
    try {
      if (!socket.destroyed) {
        socket.write(
          `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
      }
    } catch {
      // ignore write failures on an already-closed socket
    }
    socket.destroy();
  }

  private upgradeAndReject(
    socket: Duplex,
    req: IncomingMessage,
    head: Buffer,
    code: number,
    reason: string,
  ): void {
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      try {
        ws.close(code, reason);
      } catch {
        ws.terminate();
      }
    });
  }

  private onConnection(ws: WebSocket, matchId: string, requestedSince: number | null, ip: string): void {
    const client: ClientState = {
      ws,
      matchId,
      ip,
      buffer: [], // replaying: buffer live events until replay finishes
      lastSentSeq: requestedSince ?? 0,
      alive: true,
      cleaned: false,
    };

    // Join the room synchronously BEFORE any await so live events are buffered.
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(matchId, room);
    }
    room.add(client);
    this.clients.add(client);

    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      try {
        const parsed = JSON.parse(data.toString()) as { type?: unknown; t?: unknown };
        if (parsed && parsed.type === 'ping') {
          this.sendJson(client, {
            type: 'pong',
            t: typeof parsed.t === 'number' ? parsed.t : null,
            serverTime: Date.now(),
          });
        }
      } catch {
        // ignore malformed client frames
      }
    });
    ws.on('close', () => this.cleanup(client));
    ws.on('error', (err) => {
      logError('client socket error', err);
      this.cleanup(client);
    });

    void this.replayAndGoLive(client, requestedSince);
  }

  private async replayAndGoLive(client: ClientState, requestedSince: number | null): Promise<void> {
    const { matchId, ws } = client;
    let since = requestedSince;
    let currentSeq: number | null = null;
    try {
      if (since === null) {
        // No `since`: start from "now" — do not replay history.
        since = (await getMatchCurrentSeq(matchId)) ?? 0;
      }
      client.lastSentSeq = since;

      // `currentSeq` is the latest committed seq at connect time.
      currentSeq = (await getMatchCurrentSeq(matchId)) ?? since;

      this.sendJson(client, {
        type: 'hello',
        instance: INSTANCE_ID,
        matchId,
        seq: currentSeq,
        since,
      });

      const balls = await getBallsSinceAll(matchId, since);
      let lastReplayed = since;
      for (const ball of balls) {
        if (client.cleaned || ws.readyState !== WebSocket.OPEN) return;
        if (ball.seq <= lastReplayed) continue;
        if (!this.sendRaw(client, JSON.stringify(ball))) return;
        lastReplayed = ball.seq;
      }

      // ── Go live: raise the high-water mark, then flush buffered live events ──
      if (lastReplayed > client.lastSentSeq) client.lastSentSeq = lastReplayed;
      const buffered = client.buffer ?? [];
      client.buffer = [];
      for (const item of buffered) {
        if (client.cleaned || ws.readyState !== WebSocket.OPEN) return;
        if (item.event.type === 'ball') {
          const seq = Number(item.event.seq);
          if (!Number.isFinite(seq) || seq <= client.lastSentSeq) continue;
          if (!this.sendRaw(client, item.payload)) return;
          client.lastSentSeq = seq;
        } else {
          this.sendRaw(client, item.payload);
        }
      }
      // Leaving replay mode is synchronous from here on.
      client.buffer = null;
    } catch (err) {
      logError('replay failed', err);
      try {
        ws.close(1011, 'Replay failed');
      } catch {
        ws.terminate();
      }
      this.cleanup(client);
    }
  }

  private onBusEvent(event: RealtimeEvent): void {
    const matchId = typeof event.matchId === 'string' ? event.matchId : '';
    if (!matchId) return;
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;
    const payload = JSON.stringify(event);

    for (const client of room) {
      if (client.cleaned) continue;
      if (event.type === 'ball') {
        const seq = Number(event.seq);
        if (!Number.isFinite(seq)) continue;
        if (client.buffer !== null) {
          // Replaying: queue; dedupe happens at flush time against the replay high-water mark.
          if (client.buffer.length >= MAX_REPLAY_BUFFER_EVENTS) {
            this.closeSlow(client);
            continue;
          }
          client.buffer.push({ event, payload });
          continue;
        }
        if (seq <= client.lastSentSeq) continue;
        if (!this.sendRaw(client, payload)) continue;
        client.lastSentSeq = seq;
      } else if (client.buffer !== null) {
        if (client.buffer.length >= MAX_REPLAY_BUFFER_EVENTS) {
          this.closeSlow(client);
          continue;
        }
        client.buffer.push({ event, payload });
      } else {
        this.sendRaw(client, payload);
      }
    }
  }

  /** Returns false if the client was closed/dropped. */
  private sendRaw(client: ClientState, payload: string): boolean {
    const { ws } = client;
    if (client.cleaned || ws.readyState !== WebSocket.OPEN) return false;
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.closeSlow(client);
      return false;
    }
    try {
      ws.send(payload);
      return true;
    } catch (err) {
      logError('send failed', err);
      this.cleanup(client);
      return false;
    }
  }

  private sendJson(client: ClientState, value: unknown): boolean {
    return this.sendRaw(client, JSON.stringify(value));
  }

  private closeSlow(client: ClientState): void {
    try {
      client.ws.close(1013, 'Slow consumer — reconnect with since=<lastSeq> to replay.');
    } catch {
      client.ws.terminate();
    }
    this.cleanup(client);
  }

  private cleanup(client: ClientState): void {
    if (client.cleaned) return;
    client.cleaned = true;
    client.buffer = null;
    this.clients.delete(client);
    this.releaseIp(client.ip);
    const room = this.rooms.get(client.matchId);
    if (room) {
      room.delete(client);
      if (room.size === 0) this.rooms.delete(client.matchId);
    }
  }

  private heartbeat(): void {
    for (const client of this.clients) {
      if (!client.alive) {
        client.ws.terminate();
        this.cleanup(client);
        continue;
      }
      client.alive = false;
      try {
        client.ws.ping();
      } catch {
        this.cleanup(client);
      }
    }
  }

  private broadcastPresence(): void {
    if (this.clients.size === 0) return;
    const rooms = [...this.rooms.entries()].map(([matchId, set]) => ({
      matchId,
      clients: set.size,
    }));
    const payload = JSON.stringify({ type: 'presence', total: this.clients.size, rooms });
    for (const client of this.clients) {
      // Skip presence for clients still replaying history; they get their own update later.
      if (client.buffer !== null) continue;
      this.sendRaw(client, payload);
    }
  }

  async close(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    this.heartbeatTimer = null;
    this.presenceTimer = null;
    for (const client of [...this.clients]) {
      try {
        client.ws.terminate();
      } catch {
        // ignore
      }
      this.cleanup(client);
    }
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}

const globalForHub = globalThis as unknown as { __kbHub?: WsHub };

export function getHub(): WsHub {
  if (!globalForHub.__kbHub) globalForHub.__kbHub = new WsHub();
  return globalForHub.__kbHub;
}
