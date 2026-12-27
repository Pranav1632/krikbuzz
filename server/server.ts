// Custom Node server for Krikbuzz Live.
//
//   Next.js app (REST route handlers + SSR/RSC pages)
//   + raw WebSocket upgrade on /ws?matchId=<id>&since=<seq>
//   + always-on demo simulator loop (Redis leader lease when available)
//
// Dev:        tsx server/server.ts     (WEB_CONCURRENCY defaults to 1)
// Production: npm run build && npm start  (runs dist-server/server.mjs)
import './env';
import cluster, { type Worker } from 'node:cluster';
import http from 'node:http';
import { parse } from 'node:url';
import next from 'next';
import { getPort, getWebConcurrency, isFeedPollerWorker, isProduction } from './config';
import { applySchema, closeDb } from './db';
import { getBus } from './bus';
import { closeRedis } from './redis';
import { getHub } from './ws/hub';
import { seedDatabase } from './services/seed';
import { startSimulatorLoop, type SimulatorLoopHandle } from './services/simulatorLoop';
import { startLivePoller, type LiveRuntimeHandle } from './services/liveService';
import { startKeepAlive, type KeepAliveHandle } from './services/keepAlive';
import { startNewsPoller, type NewsPollerHandle } from './services/newsService';

async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 20): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      console.warn(
        `[server] ${label} attempt ${attempt}/${attempts} failed:`,
        err instanceof Error ? err.message : String(err),
      );
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw lastError;
}

async function main(): Promise<void> {
  const dev = !isProduction();
  const port = getPort();
  const hostname = process.env.HOST || '0.0.0.0';
  const instanceRole = process.env.KB_WORKER_INDEX ? `worker#${process.env.KB_WORKER_INDEX}` : 'single';

  // 1. Schema + seed (idempotent). Retries while Postgres is still starting.
  await withRetry('database bootstrap', async () => {
    await applySchema();
    await seedDatabase();
  });

  // 2. Prepare Next.js (compiles/finds routes; in dev starts HMR).
  const app = next({ dev, hostname, port });
  await app.prepare();
  const handleRequest = app.getRequestHandler();
  const handleNextUpgrade = app.getUpgradeHandler();

  // 3. Realtime hub + always-on simulator.
  const hub = getHub();
  hub.start();
  const simulator: SimulatorLoopHandle = startSimulatorLoop();
  // Real upstream feeds: Cricbuzz live-score poller + news desk (scrape -> AI -> DB).
  // Cluster-safe: only worker #0 (or the single process) runs the pollers, so N workers do
  // not multiply upstream scrapes, LLM calls and Postgres writes. Both are no-ops when
  // LIVE_DISABLED / NEWS_DISABLED are set and never throw at startup.
  const feedPollerWorker = isFeedPollerWorker();
  const livePoller: LiveRuntimeHandle | null = feedPollerWorker ? startLivePoller() : null;
  const newsPoller: NewsPollerHandle | null = feedPollerWorker ? startNewsPoller() : null;
  if (!feedPollerWorker) {
    console.log(`[server] upstream feed pollers owned by worker#0 (${instanceRole} serves HTTP/WS only)`);
  }

  // 4. HTTP server: /ws upgrades go to the hub, everything else to Next.
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error('[http] request handler failed:', err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/plain');
      }
      res.end('Internal Server Error');
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = parse(req.url ?? '/').pathname;
    if (pathname === '/ws') {
      hub.handleUpgrade(req, socket, head).catch((err) => {
        console.error('[ws] upgrade failed:', err);
        socket.destroy();
      });
      return;
    }
    // Next.js HMR socket in dev (and any framework-internal upgrades).
    handleNextUpgrade(req, socket, head).catch(() => {
      socket.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, hostname, () => resolve());
  });

  console.log(
    `[server] Krikbuzz Live ready · ${dev ? 'development' : 'production'} · ${instanceRole} · pid ${process.pid} · http://${hostname}:${port} · ws://${hostname}:${port}/ws?matchId=demo`,
  );

  // Self-ping PUBLIC_URL/api/health every 4 min in prod (worker #0 / single process) to keep PaaS free tiers warm.
  const keepAlive: KeepAliveHandle | null = feedPollerWorker ? startKeepAlive() : null;

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    console.log(`[server] ${signal} received — shutting down (${instanceRole})`);
    const force = setTimeout(() => process.exit(0), 5000);
    force.unref();
    try {
      keepAlive?.stop();
      livePoller?.stop();
      newsPoller?.stop();
      await simulator.stop();
      await hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await app.close().catch(() => undefined);
      await getBus().close().catch(() => undefined);
      await closeRedis();
      await closeDb();
    } catch (err) {
      console.error('[server] shutdown error:', err);
    }
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

// ── Cluster mode (optional, WEB_CONCURRENCY > 1) ─────────────────────────
const concurrency = getWebConcurrency();

// Round-robin connection distribution on every OS (Windows defaults to SCHED_NONE,
// which can pile every socket onto a single worker and defeat the multi-instance WS hub).
if (concurrency > 1) cluster.schedulingPolicy = cluster.SCHED_RR;

if (cluster.isPrimary && concurrency > 1) {
  const indexByWorkerId = new Map<number, number>();
  const forkWorker = (index: number): void => {
    const worker = cluster.fork({ KB_WORKER_INDEX: String(index), KB_CLUSTER_WORKERS: '1' });
    indexByWorkerId.set(worker.id, index);
  };
  for (let i = 0; i < concurrency; i += 1) forkWorker(i);
  console.log(`[server] primary ${process.pid} forked ${concurrency} workers (shared Postgres + Redis bus + lease)`);

  let stopping = false;
  cluster.on('exit', (worker: Worker, code: number, signal: string) => {
    const index = indexByWorkerId.get(worker.id) ?? 0;
    indexByWorkerId.delete(worker.id);
    if (stopping) return;
    console.error(`[server] worker ${worker.process.pid} (#${index}) exited (${signal ?? code}) — restarting`);
    setTimeout(() => forkWorker(index), 500);
  });
  const stopCluster = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    console.log(`[server] primary received ${signal} — stopping workers`);
    for (const worker of Object.values(cluster.workers ?? {})) worker?.kill(signal);
    setTimeout(() => process.exit(0), 6000);
  };
  process.once('SIGINT', () => stopCluster('SIGINT'));
  process.once('SIGTERM', () => stopCluster('SIGTERM'));
} else {
  main().catch((err) => {
    console.error('[server] fatal boot error:', err);
    process.exit(1);
  });
}
