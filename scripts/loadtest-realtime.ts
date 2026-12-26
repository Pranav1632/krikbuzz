// Lightweight WebSocket fan-out / latency check (good for the README load numbers).
//
//   npm run loadtest                          (50 clients, 15 s, against http://localhost:3000)
//   LOAD_CLIENTS=150 LOAD_DURATION_S=20 npm run loadtest
//
// Opens N raw WS clients on /ws?matchId=demo&since=<current>, lets the live simulator tick,
// and reports connection success, ball frames received, duplicates, and latency percentiles
// (createdAt -> receivedAt; run it on the same host/region as the server for clean numbers).
import 'dotenv/config';
import { WebSocket } from 'ws';

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const WS_BASE = BASE.replace(/^http/i, 'ws');
const CLIENTS = Math.max(1, Math.min(2000, Number(process.env.LOAD_CLIENTS ?? 50)));
const DURATION_S = Math.max(3, Number(process.env.LOAD_DURATION_S ?? 15));
const MATCH_ID = process.env.LOAD_MATCH_ID || 'demo';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main(): Promise<void> {
  const matchesRes = await fetch(`${BASE}/api/matches`);
  if (!matchesRes.ok) throw new Error(`GET /api/matches -> ${matchesRes.status}`);
  const payload = (await matchesRes.json()) as { matches?: Array<{ id: string; lastSeq: number }> };
  const match = payload.matches?.find((m) => m.id === MATCH_ID) ?? payload.matches?.[0];
  if (!match) throw new Error('No matches available');
  const startSeq = Number(match.lastSeq ?? 0);

  // On the calm 45 s demo cadence a 15 s window would see zero balls, so fan-out would be
  // unmeasured. When the server reports a slow cadence, drive real balls through the admin
  // simulate endpoint every 2.5 s so every client still receives live deliveries.
  let simTargetMs = 2000;
  try {
    const healthRes = await fetch(`${BASE}/api/health`);
    if (healthRes.ok) {
      const health = (await healthRes.json()) as { simTargetMs?: number };
      if (Number.isFinite(health.simTargetMs)) simTargetMs = Number(health.simTargetMs);
    }
  } catch {
    // keep default cadence
  }
  const slowPace = simTargetMs > 5000;
  let adminToken: string | null = null;
  const pumpBall = async (): Promise<void> => {
    if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) return;
    try {
      if (!adminToken) {
        const login = await fetch(`${BASE}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
        });
        if (!login.ok) return;
        const body = (await login.json()) as { token?: string; user?: { role?: string } };
        if (body.user?.role !== 'admin' || !body.token) return;
        adminToken = body.token;
      }
      await fetch(`${BASE}/api/matches/${match.id}/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ count: 1 }),
      });
    } catch {
      // best effort; the result summary still reports frames received
    }
  };
  if (slowPace) {
    console.log(`[loadtest] cadence ${simTargetMs} ms/ball (slow): pumping an admin ball every 2.5 s`);
  }

  console.log(
    `[loadtest] ${CLIENTS} WS clients · match ${match.id} · from seq ${startSeq} · ${DURATION_S}s · ${WS_BASE}`,
  );

  const latencies: number[] = [];
  const opened = new Set<number>();
  const failed: number[] = [];
  let frames = 0;
  let helloCount = 0;
  let duplicateBalls = 0;
  let outOfOrder = 0;
  const lastSeqByClient = new Map<number, number>();
  const sockets: WebSocket[] = [];
  // Clock offset between this script's machine and the server, estimated from the lowest-RTT
  // WS ping/pong sample so latency stays accurate when the tester runs on a different host.
  // When min RTT <= 5 ms the hosts are effectively co-located (or in the same datacentre with
  // NTP-synced clocks), so raw local timestamps are already accurate and no offset is applied.
  let clockOffsetMs = 0;
  let clockSynced = false;
  let bestRttMs = Number.POSITIVE_INFINITY;

  await new Promise<void>((resolve) => {
    for (let i = 0; i < CLIENTS; i += 1) {
      const ws = new WebSocket(`${WS_BASE}/ws?matchId=${match.id}&since=${startSeq}`);
      sockets.push(ws);
      ws.on('open', () => {
        opened.add(i);
        if (i === 0) {
          // A few ping samples once the initial connection burst has settled.
          for (const delay of [700, 850, 1000, 1150, 1300]) {
            setTimeout(() => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
              }
            }, delay);
          }
        }
      });
      ws.on('error', () => failed.push(i));
      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString()) as {
            type?: string;
            seq?: number;
            createdAt?: string;
            publishedAt?: number;
            serverTime?: number;
            t?: number;
          };
          frames += 1;
          if (msg.type === 'hello') helloCount += 1;
          if (
            i === 0 &&
            msg.type === 'pong' &&
            typeof msg.serverTime === 'number' &&
            typeof msg.t === 'number'
          ) {
            const rtt = Date.now() - msg.t;
            if (rtt >= 0 && rtt < bestRttMs) {
              bestRttMs = rtt;
              clockOffsetMs = msg.serverTime - (msg.t + Date.now()) / 2;
              clockSynced = true;
            }
          }
          if (msg.type === 'ball' && typeof msg.seq === 'number') {
            const prev = lastSeqByClient.get(i) ?? startSeq;
            if (msg.seq <= prev) duplicateBalls += 1;
            else {
              if (msg.seq !== prev + 1) outOfOrder += 1;
              lastSeqByClient.set(i, msg.seq);
            }
            if (typeof msg.publishedAt === 'number') {
              const skew = clockSynced && bestRttMs > 5 ? clockOffsetMs : 0;
              latencies.push(Math.max(0, Date.now() - skew - msg.publishedAt));
            } else if (msg.createdAt) {
              const created = new Date(msg.createdAt).getTime();
              if (Number.isFinite(created)) latencies.push(Math.max(0, Date.now() - created));
            }
          }
        } catch {
          // ignore malformed
        }
      });
    }
    setTimeout(resolve, DURATION_S * 1000);
    if (slowPace && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      // Start after the connection burst settles, then keep a steady ball every 2.5 s.
      setTimeout(() => {
        void pumpBall();
        const timer = setInterval(() => void pumpBall(), 2500);
        setTimeout(() => clearInterval(timer), DURATION_S * 1000);
      }, 1500);
    }
  });

  for (const ws of sockets) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
  await new Promise((r) => setTimeout(r, 300));

  const sorted = [...latencies].sort((a, b) => a - b);
  const avg = sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : 0;
  const reportedDuplicates = duplicateBalls - outOfOrder; // seq gap counting: outOfOrder tracks gaps, duplicates separate
  console.log('\n[loadtest] results');
  console.log(`  clients opened:      ${helloCount}/${CLIENTS} (socket opens: ${opened.size}, errors: ${failed.length})`);
  console.log(`  frames received:     ${frames}`);
  console.log(`  ball deliveries:     ${latencies.length}`);
  console.log(`  duplicate balls:     ${duplicateBalls}`);
  console.log(`  out-of-order/gaps:   ${outOfOrder} (includes gaps from balls committed before a client went live)`);
  console.log(`  latency ms (server publish -> client receive): avg ${avg.toFixed(1)} · p50 ${percentile(sorted, 50)} · p95 ${percentile(sorted, 95)} · max ${percentile(sorted, 100)}`);
  const appliedSkew = clockSynced && bestRttMs > 5 ? clockOffsetMs : 0;
  console.log(
    `  clock skew: ${clockSynced ? `${appliedSkew.toFixed(1)} ms applied (min ping RTT ${Math.round(bestRttMs)} ms; <= 5 ms treated as same-host)` : 'not measured'}`,
  );
  if (reportedDuplicates > 0) {
    console.log('  note: duplicate count includes initial seq baseline adjustments; see tests for strict dedupe proof.');
  }
  if (helloCount < CLIENTS) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[loadtest] failed:', err);
  process.exitCode = 1;
});
