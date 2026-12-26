import { getBus } from '../bus';
import { withTransaction } from '../db';
import type { ApplyFlags, Bucket, InningsFacts, MatchState } from '../domain/cricket';
import {
  applyBall,
  bucketForRuns,
  matchSituation,
  predictionWindow,
  scoreOf,
} from '../domain/cricket';
import { nextOutcome } from '../domain/simulator';
import { ApiError } from '../http';
import type { BallRow, WireBall } from './ballMapper';
import { serializeBallRow } from './ballMapper';
import { enqueueCommentary } from './commentary';
import { getLeaderboardTop } from './predictionService';
import { sendWicketPush } from './pushService';
import { runRetention } from './retention';
import { createPendingSummaryTx, enqueueSummaryJob } from './summaryService';

export interface ScoredPrediction {
  userId: string;
  points: number;
  bucket: Bucket;
}

export interface SimulateOptions {
  rng?: () => number;
  /** Set false in pure ball tests to skip async post-commit jobs (commentary/summary/retention). */
  jobs?: boolean;
}

export interface SimulateResult {
  matchId: string;
  ball: WireBall;
  flags: ApplyFlags;
  /** Cycle of the ball that was just bowled. */
  cycle: number;
  /** Cycle stored in match_state after the ball (increments when a cycle completes). */
  nextCycle: number;
  nextState: MatchState;
  scored: ScoredPrediction[];
  overRuns: number | null;
  actualBucket: Bucket | null;
  inningsFacts: InningsFacts | null;
  summaryId: number | null;
}

interface TxStateRow {
  cycle: number;
  state: MatchState;
  last_seq: string | number;
}

interface ScoredRow {
  user_id: string;
  points: number;
  bucket: Bucket;
}

/**
 * THE single writer for match data. One transaction per delivery:
 *   SELECT ... FOR UPDATE on match_state  -> serialize every tick / admin simulate call
 *   nextOutcome + applyBall               -> pure rules engine
 *   INSERT ball (unique match_id, seq)    -> durable sequence
 *   score predictions + upsert totals     -> inside the same tx (exactly once)
 *   persist pending innings summary       -> when an innings ends
 *   UPDATE match_state (state, cycle, last_seq)
 * After COMMIT: publish flat ball event immediately (local-first), then async jobs.
 */
export async function simulateNextBall(
  matchId: string,
  options: SimulateOptions = {},
): Promise<SimulateResult> {
  const rng = options.rng ?? Math.random;
  const runJobs = options.jobs !== false;

  const committed = await withTransaction(async (client) => {
    const stateRes = await client.query<TxStateRow>(
      `SELECT cycle, state, last_seq FROM match_state WHERE match_id = $1 FOR UPDATE`,
      [matchId],
    );
    const row = stateRes.rows[0];
    if (!row) {
      throw new ApiError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
    }

    const cycle = Number(row.cycle);
    const seq = Number(row.last_seq) + 1;
    const currentState = row.state;

    const outcome = nextOutcome(currentState, rng);
    const applied = applyBall(currentState, outcome);
    const b = applied.ball;

    const inserted = await client.query<BallRow>(
      `INSERT INTO balls (
         match_id, seq, cycle, innings, over, ball_in_over, legal_ball_no,
         batter, non_striker, bowler, runs, bat_runs, extra_runs, extra_type,
         is_legal, is_wicket, wicket_type, dismissed,
         score_runs, score_wickets, legal_balls
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21
       ) RETURNING *`,
      [
        matchId,
        seq,
        cycle,
        b.innings,
        b.over,
        b.ballInOver,
        b.legalBallNo,
        b.batter,
        b.nonStriker,
        b.bowler,
        b.runs,
        b.batRuns,
        b.extraRuns,
        b.extraType,
        b.isLegal,
        b.isWicket,
        b.wicketType,
        b.dismissed,
        b.score.runs,
        b.score.wickets,
        b.score.legalBalls,
      ],
    );
    const ballRow = inserted.rows[0];

    let scored: ScoredPrediction[] = [];
    let overRuns: number | null = null;
    let actualBucket: Bucket | null = null;

    // Score predictions when the over finishes OR the innings ends mid-over.
    if (applied.flags.overCompleted || applied.flags.inningsEnded) {
      const sumRes = await client.query<{ total: number }>(
        `SELECT COALESCE(SUM(runs), 0)::int AS total
         FROM balls
         WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4`,
        [matchId, cycle, b.innings, b.over],
      );
      overRuns = Number(sumRes.rows[0]?.total ?? 0);
      actualBucket = bucketForRuns(overRuns);

      const updated = await client.query<ScoredRow>(
        `UPDATE predictions
         SET status = 'scored',
             runs = $5,
             points = CASE
               WHEN bucket = $6 THEN 10
               WHEN (bucket = '0-5' AND $6 = '6-10')
                 OR (bucket = '6-10' AND $6 IN ('0-5', '11+'))
                 OR (bucket = '11+' AND $6 = '6-10') THEN 3
               ELSE 0
             END,
             scored_at = now()
         WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4 AND status = 'pending'
         RETURNING user_id, points, bucket`,
        [matchId, cycle, b.innings, b.over, overRuns, actualBucket],
      );

      scored = updated.rows.map((r) => ({
        userId: r.user_id,
        points: Number(r.points),
        bucket: r.bucket,
      }));

      for (const entry of scored) {
        await client.query(
          `INSERT INTO leaderboard_totals (match_id, user_id, points, exact_hits, near_hits, scored_count, updated_at)
           VALUES ($1, $2, $3, $4, $5, 1, now())
           ON CONFLICT (match_id, user_id) DO UPDATE SET
             points = leaderboard_totals.points + EXCLUDED.points,
             exact_hits = leaderboard_totals.exact_hits + EXCLUDED.exact_hits,
             near_hits = leaderboard_totals.near_hits + EXCLUDED.near_hits,
             scored_count = leaderboard_totals.scored_count + 1,
             updated_at = now()`,
          [matchId, entry.userId, entry.points, entry.points === 10 ? 1 : 0, entry.points === 3 ? 1 : 0],
        );
      }

      // Overs that will never be bowled (innings ended) must not stay pending forever.
      if (applied.flags.inningsEnded) {
        await client.query(
          `UPDATE predictions
           SET status = 'void'
           WHERE match_id = $1 AND cycle = $2 AND innings <= $3 AND status = 'pending'`,
          [matchId, cycle, b.innings],
        );
      }
    }

    let summaryId: number | null = null;
    if (applied.flags.inningsEnded && applied.inningsFacts) {
      summaryId = await createPendingSummaryTx(client, {
        matchId,
        cycle,
        innings: b.innings,
        facts: applied.inningsFacts,
      });
    }

    const nextCycle = cycle + (applied.flags.cycleCompleted ? 1 : 0);
    await client.query(
      `UPDATE match_state
       SET cycle = $2, state = $3::jsonb, last_seq = $4, updated_at = now()
       WHERE match_id = $1`,
      [matchId, nextCycle, JSON.stringify(applied.nextState), seq],
    );

    return {
      ball: serializeBallRow(ballRow),
      flags: applied.flags,
      cycle,
      nextCycle,
      nextState: applied.nextState,
      scored,
      overRuns,
      actualBucket,
      inningsFacts: applied.inningsFacts,
      summaryId,
    };
  });

  // ── Post-commit: broadcast first, everything else async ────────────────
  const bus = getBus();

  // Flat ball message (type:"ball", seq, runs, ... at top level) — local-first fan-out.
  // matchId is carried alongside (not inside the replay payload) so the WS hub can route it.
  // publishedAt (server clock, ms) lets latency be measured without trusting the DB clock.
  bus.publish({ ...committed.ball, matchId, publishedAt: Date.now() });

  // Tell clients which prediction window is open now, plus the latest scoreboard situation.
  const window = predictionWindow(committed.nextState);
  const situation = matchSituation(committed.nextState);
  bus.publish({
    type: 'prediction_window',
    matchId,
    cycle: committed.nextCycle,
    innings: window.innings,
    over: window.over,
    open: window.open,
    target: situation.target,
    runsNeeded: situation.runsNeeded,
    ballsRemaining: situation.ballsRemaining,
    requiredRate: situation.requiredRate,
    striker: committed.nextState.striker,
    nonStriker: committed.nextState.nonStriker,
    bowler: committed.nextState.bowler,
    lastWicket: committed.nextState.lastWicket,
  });

  if (committed.scored.length > 0 && committed.overRuns !== null && committed.actualBucket !== null) {
    bus.publish({
      type: 'prediction_result',
      matchId,
      seq: committed.ball.seq,
      cycle: committed.cycle,
      innings: committed.ball.innings,
      over: committed.ball.over,
      runs: committed.overRuns,
      bucket: committed.actualBucket,
      results: committed.scored,
    });
    void getLeaderboardTop(matchId, 10)
      .then((top) => {
        bus.publish({ type: 'leaderboard', matchId, cycle: committed.nextCycle, top });
      })
      .catch((err) => console.error('[ball] leaderboard broadcast failed:', err));
  }

  if (runJobs) {
    enqueueCommentary(matchId, committed.ball);
    if (committed.ball.isWicket) {
      // Wicket push notifications run off the hot path; failures are logged and swallowed.
      void sendWicketPush({ matchId, ball: committed.ball }).catch((err) =>
        console.error('[ball] wicket push failed:', err instanceof Error ? err.message : err),
      );
    }
    if (committed.summaryId !== null && committed.inningsFacts) {
      enqueueSummaryJob({
        summaryId: committed.summaryId,
        matchId,
        cycle: committed.cycle,
        innings: committed.ball.innings,
        facts: committed.inningsFacts,
      });
    }
    if (committed.flags.cycleCompleted) {
      bus.publish({
        type: 'cycle',
        matchId,
        cycle: committed.nextCycle,
        matchState: {
          innings: committed.nextState.innings,
          score: scoreOf(committed.nextState),
        },
      });
      void runRetention(matchId, committed.nextCycle).catch((err) =>
        console.error('[ball] retention failed:', err),
      );
    }
  }

  return { matchId, ...committed };
}

export async function simulateBalls(
  matchId: string,
  count: number,
  options: SimulateOptions = {},
): Promise<SimulateResult[]> {
  const results: SimulateResult[] = [];
  for (let i = 0; i < count; i += 1) {
    results.push(await simulateNextBall(matchId, options));
  }
  return results;
}
