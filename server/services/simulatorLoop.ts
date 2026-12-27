// Always-on demo simulator loop.
//
// - One worker drives the clock, elected with a short Redis lease when Redis is available
//   (`SET NX PX 3000`, renewed every 1 s). With no Redis, only cluster worker 0 runs it.
// - Target cadence is SIM_TARGET_MS (default 45000 ms => one 6-ball over takes ~4.5 minutes,
//   the product pace the user asked for), work-time compensated. Set SIM_TARGET_MS=2000 for the
//   fast demo cadence (one ball every ~2 s, as in the original brief).
// - The loop never overlaps ticks: a tick starts only after the previous one settled.
//   Even if the leader lease flaps, `FOR UPDATE` on match_state serializes writers and
//   `UNIQUE (match_id, seq)` keeps the feed monotonic.
// - On boot (or after a stall) the first ball is bowled immediately when the last ball
//   is older than one cadence.
import { randomUUID } from 'node:crypto';
import { getSimTargetMs } from '../config';
import { getRedis, waitForRedisReady } from '../redis';
import { getRuntimeSimTargetMs, isSimulatorPaused, onSimulatorControlChange } from '../runtimeControls';
import { simulateNextBall } from './ballService';
import { getLastBallCreatedAt } from './matchService';
import { DEMO_MATCH_ID } from './seed';

const LEASE_KEY = 'krikbuzz:sim:leader';
const LEASE_TTL_MS = 3000;
const LEASE_RENEW_MS = 1000;
const ERROR_BACKOFF_MS = 1000;
const MAX_SIM_TARGET_MS = 60_000;
const DEFAULT_SIM_TARGET_MS = 45_000;

const RENEW_OR_ACQUIRE_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
local ok = redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2])
if ok then return 1 end
return 0
`;

export interface SimulatorLoopOptions {
  matchId?: string;
  targetMs?: number;
  /** Redis lease holder identity; defaults to a random per-loop id. */
  workerId?: string;
  /** Force-disable Redis lease (tests / single process). */
  forceLeader?: boolean;
}

export interface SimulatorLoopHandle {
  stop(): Promise<void>;
  readonly isLeader: () => boolean;
  readonly ticks: () => number;
  /** Run one tick immediately (test helper). */
  runTick(): Promise<boolean>;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }
    function onAbort(): void {
      done();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function startSimulatorLoop(options: SimulatorLoopOptions = {}): SimulatorLoopHandle {
  const matchId = options.matchId ?? DEMO_MATCH_ID;
  const rawTarget = options.targetMs ?? getSimTargetMs();
  const targetMs = Math.min(
    MAX_SIM_TARGET_MS,
    Math.max(500, Number.isFinite(rawTarget) ? Math.round(rawTarget) : DEFAULT_SIM_TARGET_MS),
  );
  // On boot (or after a stall) bowl immediately when the last ball is older than one cadence.
  const staleThresholdMs = Math.max(3000, targetMs);
  const workerId = options.workerId ?? randomUUID();
  const redis = options.forceLeader ? null : getRedis();
  const useLease = Boolean(redis) && !options.forceLeader;
  // Without Redis: only the first cluster worker (or a single process) may drive the demo.
  const clustered = process.env.KB_CLUSTER_WORKERS === '1';
  const localAllowed = clustered ? process.env.KB_WORKER_INDEX === '0' : true;

  let stopped = false;
  let leader = !useLease && localAllowed;
  let tickCount = 0;
  let loopPromise: Promise<void> | null = null;
  const abort = new AbortController();

  async function renewLease(): Promise<boolean> {
    if (!useLease || !redis) return localAllowed;
    // Until the connection is ready (boot / reconnect), keep the last known role silently.
    if (redis.status !== 'ready') return leader;
    try {
      const result = await redis.eval(
        RENEW_OR_ACQUIRE_LUA,
        1,
        LEASE_KEY,
        workerId,
        String(LEASE_TTL_MS),
      );
      leader = Number(result) === 1;
    } catch (err) {
      // Redis hiccup: keep last known leadership; the DB row lock still prevents corruption.
      console.error(
        '[sim] lease renew failed:',
        err instanceof Error ? err.message : String(err),
      );
    }
    return leader;
  }

  async function runTick(): Promise<boolean> {
    if (stopped) return false;
    if (isSimulatorPaused()) return false;
    if (useLease) await renewLease();
    if (!leader) return false;
    try {
      await simulateNextBall(matchId);
      tickCount += 1;
      return true;
    } catch (err) {
      console.error(
        `[sim] tick failed for match ${matchId}:`,
        err instanceof Error ? err.message : String(err),
      );
      return false;
    }
  }

  async function loop(): Promise<void> {
    const leaseTimer = useLease
      ? setInterval(() => {
          void renewLease();
        }, LEASE_RENEW_MS)
      : null;
    leaseTimer?.unref?.();

    // Initial acquisition: give the Redis connection a brief moment to come up first.
    if (useLease && redis) {
      await waitForRedisReady(redis, 1500);
      await renewLease();
    }

    // If the feed is stale on startup, bowl immediately instead of waiting one interval.
    let firstTickImmediate = false;
    try {
      const last = await getLastBallCreatedAt(matchId);
      firstTickImmediate = !last || Date.now() - last.getTime() >= staleThresholdMs;
    } catch (err) {
      console.error('[sim] startup freshness check failed:', err);
    }

    let nextTickAt = Date.now() + (firstTickImmediate ? 0 : getRuntimeSimTargetMs());
    let wakeAbort = new AbortController();
    const offControl = onSimulatorControlChange(() => {
      nextTickAt = Date.now();
      wakeAbort.abort();
    });
    const combinedAbort = (): AbortSignal => {
      if (wakeAbort.signal.aborted) wakeAbort = new AbortController();
      return AbortSignal.any([abort.signal, wakeAbort.signal]);
    };
    try {
      while (!stopped) {
        const currentTargetMs = options.targetMs ?? getRuntimeSimTargetMs();
        if (isSimulatorPaused()) {
          await sleep(1000, combinedAbort());
          continue;
        }
        const wait = nextTickAt - Date.now();
        if (wait > 0) await sleep(wait, combinedAbort());
        if (stopped) break;
        if (isSimulatorPaused()) continue;

        const tickStart = Date.now();
        const ok = await runTick();
        const finished = Date.now();

        if (ok) {
          // Work-time compensated schedule; never drift more than one interval.
          nextTickAt += currentTargetMs;
          if (nextTickAt < finished) nextTickAt = finished + Math.min(currentTargetMs, 1200);
        } else if (useLease && !leader) {
          // Follower: poll often so failover is fast after the lease expires.
          const retryAt = Math.min(tickStart + 500, Date.now() + 500);
          nextTickAt = retryAt;
        } else {
          // Error backoff, bounded by the configured cadence.
          nextTickAt = Math.min(finished + ERROR_BACKOFF_MS, finished + currentTargetMs);
        }
      }
    } finally {
      offControl();
      if (leaseTimer) clearInterval(leaseTimer);
      if (useLease && redis && redis.status === 'ready') {
        // Best-effort release only if we still own the lease.
        try {
          await redis.eval(
            `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`,
            1,
            LEASE_KEY,
            workerId,
          );
        } catch {
          // ignore release failure; lease expires in 3 s
        }
      }
    }
  }

  loopPromise = loop().catch((err) => console.error('[sim] loop crashed:', err));

  return {
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      abort.abort();
      await loopPromise;
    },
    isLeader: () => leader,
    ticks: () => tickCount,
    runTick,
  };
}
