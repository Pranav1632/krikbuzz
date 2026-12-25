import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { getBus } from '@/server/bus';
import { simulateNextBall } from '@/server/services/ballService';
import { WsHub } from '@/server/ws/hub';
import * as predictionsRoute from '@/app/api/matches/[id]/predictions/route';
import { ctx, jsonReq, resetDb, signupFan, waitFor } from './helpers';

const RNG_SINGLE = () => 0.4; // every delivery is a 1-run single

interface TestClient {
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
  closed: { code: number; reason: string } | null;
  opened: boolean;
}

let server: Server;
let hub: WsHub;
let httpPort: number;
const openClients: TestClient[] = [];

function simulateOne() {
  return simulateNextBall('demo', { rng: RNG_SINGLE, jobs: false });
}

function connect(query: string): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${httpPort}/ws?${query}`);
    const client: TestClient = { ws, messages: [], closed: null, opened: false };
    openClients.push(client);
    const timer = setTimeout(() => reject(new Error(`connect timed out for ${query}`)), 8000);
    ws.on('message', (data) => {
      try {
        client.messages.push(JSON.parse(data.toString()) as Record<string, unknown>);
      } catch {
        // ignore unparseable frames
      }
    });
    ws.on('close', (code, reason) => {
      client.closed = { code, reason: reason.toString() };
    });
    ws.on('error', () => {
      // Individual tests assert on close codes; swallow expected socket errors.
    });
    ws.on('open', () => {
      client.opened = true;
      clearTimeout(timer);
      resolve(client);
    });
  });
}

function ballsOf(client: TestClient): Array<Record<string, unknown>> {
  return client.messages.filter((m) => m.type === 'ball');
}

function ballSeqs(client: TestClient): number[] {
  return ballsOf(client).map((m) => Number(m.seq));
}

async function waitForBalls(client: TestClient, count: number): Promise<void> {
  await waitFor(async () => ballsOf(client).length >= count, { timeoutMs: 6000, intervalMs: 15 });
}

beforeAll(async () => {
  hub = new WsHub();
  hub.start();
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  server.on('upgrade', (req, socket, head) => {
    void hub.handleUpgrade(req, socket, head);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  httpPort = (server.address() as AddressInfo).port;
});

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  for (const client of openClients.splice(0)) {
    client.ws.removeAllListeners();
    client.ws.on('error', () => {});
    try {
      client.ws.terminate();
    } catch {
      // already closed
    }
  }
  await waitFor(async () => hub.clientCount() === 0, { timeoutMs: 4000, intervalMs: 20 });
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('raw WebSocket /ws feed', () => {
  it('replays missed balls strictly after `since` in order, then delivers live balls', async () => {
    await simulateOne();
    await simulateOne();
    await simulateOne(); // seq 1, 2, 3 committed before connect

    const client = await connect('matchId=demo&since=1');
    await waitFor(() => client.messages.some((m) => m.type === 'hello'), { timeoutMs: 4000, intervalMs: 10 });
    const hello = client.messages.find((m) => m.type === 'hello')!;
    expect(hello).toMatchObject({ type: 'hello', matchId: 'demo', since: 1, seq: 3 });

    await waitForBalls(client, 2);
    expect(ballSeqs(client)).toEqual([2, 3]);

    // The flat ball payload keeps the contract shape.
    const first = ballsOf(client)[0];
    expect(first).toMatchObject({ type: 'ball', seq: 2, innings: 1, over: 0, runs: 1, batRuns: 1, extraType: null, isWicket: false });
    expect(first.score).toMatchObject({ runs: 2, wickets: 0 });
    expect(first.commentary === null || typeof first.commentary === 'string').toBe(true);

    // Now live: the next simulated ball must arrive on the same socket.
    await simulateOne();
    await waitForBalls(client, 3);
    expect(ballSeqs(client)).toEqual([2, 3, 4]);
    expect(ballsOf(client)[2].matchId).toBe('demo');
  });

  it('with no `since`, skips history and only streams future balls; since=0 replays everything retained', async () => {
    await simulateOne();
    await simulateOne();

    const noSince = await connect('matchId=demo');
    await waitFor(() => noSince.messages.some((m) => m.type === 'hello'), { timeoutMs: 4000, intervalMs: 10 });
    expect(noSince.messages.find((m) => m.type === 'hello')).toMatchObject({ since: 2, seq: 2 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(ballSeqs(noSince)).toEqual([]);

    const fromZero = await connect('matchId=demo&since=0');
    await waitForBalls(fromZero, 2);
    expect(ballSeqs(fromZero)).toEqual([1, 2]);
    expect(ballSeqs(noSince)).toEqual([]);

    await simulateOne();
    await waitForBalls(noSince, 1);
    await waitForBalls(fromZero, 3);
    expect(ballSeqs(noSince)).toEqual([3]);
    expect(ballSeqs(fromZero)).toEqual([1, 2, 3]);
  });

  it('reconnecting with since=<lastSeq> never duplicates balls (exactly-once across replay + live)', async () => {
    await simulateOne();
    await simulateOne();
    await simulateOne();

    const first = await connect('matchId=demo&since=0');
    await waitForBalls(first, 3);
    const lastSeen = Math.max(...ballSeqs(first));
    expect(lastSeen).toBe(3);
    first.ws.close();
    await waitFor(() => first.closed !== null, { timeoutMs: 3000, intervalMs: 10 });

    // While disconnected, two more balls happen.
    await simulateOne();
    await simulateOne();

    const resumed = await connect(`matchId=demo&since=${lastSeen}`);
    await waitForBalls(resumed, 2);
    expect(ballSeqs(resumed)).toEqual([4, 5]);
    expect(new Set(ballSeqs(resumed)).size).toBe(ballSeqs(resumed).length);

    // No stale repeats while live.
    await simulateOne();
    await waitForBalls(resumed, 3);
    expect(ballSeqs(resumed)).toEqual([4, 5, 6]);
  });

  it('buffers live events that occur during replay, dedupes seq <= last sent, and preserves strict order', async () => {
    await simulateOne();
    await simulateOne(); // seq 1, 2 stored

    const client = await connect('matchId=demo&since=0');
    await waitFor(() => client.messages.some((m) => m.type === 'hello'), { timeoutMs: 4000, intervalMs: 10 });

    // Publish synthetic live events immediately (likely during/just after replay):
    // seq 2 duplicates a replayed ball; seq 3 and 4 are new; seq 3 repeated must be dropped.
    const bus = getBus();
    const fake = (seq: number) => ({ type: 'ball', matchId: 'demo', seq, runs: 1, batRuns: 1, comment: 'synthetic' });
    bus.publish(fake(2));
    bus.publish(fake(3));
    bus.publish(fake(4));
    bus.publish(fake(3));
    bus.publish(fake(5));

    await waitForBalls(client, 5);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(ballSeqs(client)).toEqual([1, 2, 3, 4, 5]);
  });

  it('answers application-level ping with pong echoing the client timestamp', async () => {
    const client = await connect('matchId=demo&since=0');
    const sentAt = Date.now();
    client.ws.send(JSON.stringify({ type: 'ping', t: sentAt }));
    const pong = await waitFor(
      async () => client.messages.find((m) => m.type === 'pong'),
      { timeoutMs: 3000, intervalMs: 10 },
    );
    expect(pong).toMatchObject({ type: 'pong', t: sentAt });
    expect(typeof pong.serverTime).toBe('number');

    // Malformed frames and binary frames are ignored without dropping the socket.
    client.ws.send('not json at all');
    client.ws.send(Buffer.from([1, 2, 3]), { binary: true });
    await simulateOne();
    await waitForBalls(client, 1);
    expect(client.closed).toBeNull();
  });

  it('rejects missing/invalid query params with close code 4400', async () => {
    for (const query of ['', 'since=0', 'matchId=demo&since=-1', 'matchId=demo&since=abc', 'matchId=demo&since=1.5']) {
      const client = await connect(query);
      await waitFor(() => client.closed !== null, { timeoutMs: 3000, intervalMs: 10 });
      expect(client.closed?.code, `query "${query}"`).toBe(4400);
      expect(client.messages.some((m) => m.type === 'hello')).toBe(false);
    }
  });

  it('rejects an unknown match with close code 4404', async () => {
    const client = await connect('matchId=does-not-exist&since=0');
    await waitFor(() => client.closed !== null, { timeoutMs: 3000, intervalMs: 10 });
    expect(client.closed?.code).toBe(4404);
    expect(client.messages.some((m) => m.type === 'hello')).toBe(false);
  });

  it('broadcasts presence snapshots with per-room client counts', async () => {
    const a = await connect('matchId=demo&since=0');
    const b = await connect('matchId=demo&since=0');
    expect(a.opened && b.opened).toBe(true);

    const presence = await waitFor(
      async () =>
        a.messages.find(
          (m) => m.type === 'presence' && Number(m.total) >= 2 && Array.isArray(m.rooms) &&
            (m.rooms as Array<{ matchId: string; clients: number }>).some((r) => r.matchId === 'demo' && r.clients >= 2),
        ),
      { timeoutMs: 6000, intervalMs: 25 },
    );
    expect(presence.type).toBe('presence');
    expect(hub.stats().connections).toBeGreaterThanOrEqual(2);
    expect(hub.stats().rooms.find((r) => r.matchId === 'demo')?.clients).toBeGreaterThanOrEqual(2);
  });

  it('also fans out prediction windows, results and leaderboard events alongside ball events', async () => {
    const fan = await signupFan('wsfan', 'WS Fan');
    const placed = await predictionsRoute.POST(
      jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        token: fan.token,
        body: { innings: 1, over: 0, bucket: '0-5' },
      }),
      ctx('demo'),
    );
    expect(placed.status).toBe(201);

    const client = await connect('matchId=demo&since=0');
    await simulateOne(); // seq 1 opens over 0's prediction window
    await simulateOne(); // ...

    // Complete the over (6 legal balls) so the window rotates and a ball completes.
    for (let i = 0; i < 4; i += 1) await simulateOne();

    await waitForBalls(client, 6);
    await waitFor(
      async () => client.messages.some((m) => m.type === 'prediction_window'),
      { timeoutMs: 5000, intervalMs: 15 },
    );
    const windows = client.messages.filter((m) => m.type === 'prediction_window');
    expect(windows.length).toBeGreaterThan(0);
    expect(windows[0]).toMatchObject({ type: 'prediction_window', matchId: 'demo', innings: 1 });
    expect(ballSeqs(client)).toEqual([1, 2, 3, 4, 5, 6]);

    const result = await waitFor(
      async () => client.messages.find((m) => m.type === 'prediction_result'),
      { timeoutMs: 5000, intervalMs: 15 },
    );
    expect(result).toMatchObject({ type: 'prediction_result', matchId: 'demo', over: 0, runs: 6, bucket: '6-10' });
    const results = result.results as Array<{ userId: string; points: number }>;
    expect(results.find((r) => r.userId === fan.user.id)?.points).toBe(3);

    await waitFor(async () => client.messages.some((m) => m.type === 'leaderboard'), { timeoutMs: 5000, intervalMs: 15 });
    const board = client.messages.find((m) => m.type === 'leaderboard')!;
    expect(board).toMatchObject({ type: 'leaderboard', matchId: 'demo' });
    const top = board.top as Array<{ userId: string; points: number }>;
    expect(top.find((r) => r.userId === fan.user.id)?.points).toBe(3);
  });
});
