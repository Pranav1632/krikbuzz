# Architecture — Krikbuzz Live

This document explains how Krikbuzz Live is put together: the runtime topology, how a ball travels from simulator to every phone, the data model and its locking rules, how the AI is kept grounded, how two instances cooperate, and the trade-offs behind each choice.

---

## 1. Goals & constraints

| # | Requirement | Architectural consequence |
|---|---|---|
| M1 | Auth with fan/admin roles | Stateless JWT (HS256, 7 days) verifies on every request; role checks live on the server (`withAuth`, `withAdmin`), never in the client |
| M2 | Live ball-by-ball, REST + **raw** WS | A custom Node HTTP server hosts Next.js **and** a `ws` server on `/ws`; an always-on simulator ticks every ~2 s for match `demo` |
| M3 | Reconnect replay with no dupes/gaps | Monotonic `seq` per match; WS `since` cursor; replay-then-live buffering; DB replay; client dedupe |
| M4 | Predictions + live leaderboard | One writer for match state, prediction window derived from that state, scoring inside the ball transaction |
| M5 | Realtime chat + rate limit + AI moderation | Sliding-window limiter in Redis (Lua), two-layer moderation, `422` on block, `429` + `Retry-After` on limit |
| M6 | Grounded AI that never blocks the feed | AI work runs **after** commit on async queues; deterministic templates are the fallback; every model output passes a numeric-grounding validator; Ask renders answers only from stored facts |
| G1 | Scale WS across 2 instances | Redis pub/sub bus for broadcast, Redis leader lease for the single simulator writer, Redis for shared rate limiting, Node `cluster` with round-robin accept |
| G2 | AI innings summary + 3 highlights | Summary job triggered inside the innings-ending ball transaction, stored in `innings_summaries`, broadcast as `innings_summary` |
| – | Bonus (push, PWA offline, voice) | **Not implemented** — reserved table only |

**Non-goals for this build:** multi-match scheduling/real external data feeds, horizontal Redis clustering, push/PWA/voice, persistent full-season archives.

---

## 2. System overview

```mermaid
flowchart LR
  subgraph Client["Browser (mobile-first PWA-ready page)"]
    UI["React 19 client components"]
    Hook["useMatchStream<br/>WS + reconnect + since cursor"]
    SSR["SSR snapshot<br/>(app/page.tsx)"]
  end

  subgraph Node["Custom Node server — 1..N workers (cluster, WEB_CONCURRENCY)"]
    Next["Next.js 16 App Router<br/>SSR + REST route handlers"]
    Hub["WS Hub /ws<br/>rooms + replay buffer + dedupe"]
    Sim["Simulator loop<br/>(only Redis lease holder ticks)"]
    Svc["Domain services<br/>ball · prediction · chat · ask<br/>commentary · summary · moderation"]
    Bus["EventBus<br/>Redis pub/sub or LocalBus"]
  end

  subgraph Ext["External services"]
    PG[("PostgreSQL 16<br/>users · matches · match_state<br/>balls · predictions · leaderboard_totals<br/>chat_messages · summaries")]
    RD[("Redis 7<br/>pub/sub · rate-limit ZSET<br/>simulator lease")]
    LLM["Gemini 4 Hydrogen<br/>(optional, via @google/genai)"]
  end

  SSR -->|"direct SQL at request time"| PG
  UI --> Hook
  Hook <-->|"raw WebSocket ws://host/ws?matchId=&since="| Hub
  UI -->|"REST: /api/auth, /predictions, /chat, /ask, /leaderboard"| Next
  Next --> Svc
  Svc --> PG
  Svc -->|"post-commit events"| Bus
  Bus -->|"local + remote fan-out"| Hub
  Hub --> Hook
  Sim --> Svc
  Sim <-->|"lease key"| RD
  Bus <-->|"channel krikbuzz:events"| RD
  Svc -->|"rate-limit Lua"| RD
  Svc -.->|"async commentary / summary / moderation / ask routing"| LLM
```

At runtime there is **one process tree**:

1. `server/server.ts` boots the database schema/seed (with retries), prepares Next.js, starts the WS hub, starts the simulator, and listens on `PORT`.
2. HTTP requests that are not `/ws` upgrades go to Next.js (SSR page + REST route handlers).
3. `/ws` upgrades go to the WS hub in the same process — no separate WebSocket port or service.
4. With `WEB_CONCURRENCY=2`, a cluster primary forks two identical workers; each has its own Next.js instance, WS hub and simulator loop, all coordinating through Postgres + Redis.

### Directory map

| Path | Role |
|---|---|
| `app/page.tsx` | Server-rendered match centre; loads the match detail, recent balls/chat/summaries from Postgres (`dynamic = "force-dynamic"`) |
| `app/api/**/route.ts` | REST handlers (`/health`, `/auth/*`, `/matches`, `/matches/:id/*`) |
| `app/loading.tsx`, `app/error.tsx` | Route-level skeleton and error boundary |
| `components/` | `MatchCentre` orchestrator + scoreboard, ball feed, prediction panel, leaderboard, chat, ask, summaries, header, auth modal |
| `hooks/useMatchStream.ts` | WS lifecycle, reconnect backoff, `since` cursor, dedupe, REST resync/polling fallback, RTT ping, presence |
| `lib/` | Shared client types, API client (`lib/api.ts`), formatting helpers |
| `server/server.ts` | Custom HTTP server, upgrade routing, cluster boot, graceful shutdown |
| `server/ws/hub.ts` | Room management, upgrade validation, replay buffer, fan-out, heartbeat, presence |
| `server/bus.ts` | `EventBus` abstraction: `RedisBus` (pub/sub) and `LocalBus` (single process / tests) |
| `server/domain/cricket.ts` | Pure rules engine: deliveries, extras, strike rotation, innings/cycle transitions, prediction windows, points |
| `server/domain/simulator.ts` | Weighted outcome generator (phase-dependent) |
| `server/domain/teams.ts` | Team names, squads, batting order, bowling attack |
| `server/services/*` | Ball writer, match queries, predictions, chat, rate limit, moderation, commentary, summaries, Ask, simulator loop, seed, retention |
| `server/llm/*` | `LlmProvider` interface, Gemini provider, mock provider, grounding validators, deterministic templates |
| `server/schema.ts` | Full idempotent SQL schema |
| `scripts/` | `migrate.ts`, `seed.ts`, `verify-live.ts` (44 contract checks), `loadtest-realtime.ts`, `build-server.mjs` |
| `tests/` | Vitest suites: domain (24), LLM guardrails (53), HTTP API (19), WS hub (9) |

---

## 3. Lifecycle of a delivery (the hot path)

```mermaid
sequenceDiagram
  autonumber
  participant Sim as Simulator leader (or admin POST /simulate)
  participant PG as PostgreSQL
  participant Bus as EventBus (Redis)
  participant HubA as WS Hub — instance A
  participant HubB as WS Hub — instance B
  participant C as Fans

  Sim->>PG: BEGIN
  Sim->>PG: SELECT cycle, state, last_seq FROM match_state WHERE match_id=$1 FOR UPDATE
  Note over Sim: nextOutcome(state, rng) -> applyBall(state, outcome)<br/>pure rules engine: runs, extras, strike, wickets, innings/cycle flags
  Sim->>PG: INSERT INTO balls (match_id, seq, ...) — UNIQUE(match_id, seq)
  alt over completed or innings ended
    Sim->>PG: SUM(runs) for the over -> UPDATE predictions SET points/status (pending only)
    Sim->>PG: UPSERT leaderboard_totals per scored fan
  end
  alt innings ended
    Sim->>PG: INSERT pending innings_summaries (facts snapshot)
  end
  Sim->>PG: UPDATE match_state SET state, cycle, last_seq, updated_at
  Sim->>PG: COMMIT
  Sim->>Bus: publish {type:"ball", seq, ..., matchId, publishedAt}
  Bus-->>HubA: local first (no Redis hop)
  Bus-->>HubB: Redis channel krikbuzz:events
  HubA-->>C: flat ball frame to room "demo" (only seq > lastSentSeq)
  HubB-->>C: flat ball frame to room "demo"
  Sim->>Bus: publish prediction_window (next open window + chase context)
  opt over scored
    Sim->>Bus: publish prediction_result {runs, bucket, results[]}
    Sim-->>Bus: (async) leaderboard top 10
  end
  Sim-->>Sim: (async) enqueueCommentary(ball) — never awaited by the commit/broadcast
  Sim-->>Sim: (async) enqueueSummaryJob(facts) when innings ended
  Sim-->>Sim: (async) runRetention + cycle event when cycle completed
```

Key properties:

- **One writer, one transaction per ball.** `SELECT … FOR UPDATE` on the single `match_state` row serializes the simulator leader, any admin `simulate` call, and any other writer. `seq = last_seq + 1` is decided inside the lock; `UNIQUE (match_id, seq)` makes duplicate or reordered ball rows impossible even if two writers ever raced (e.g. a transient lease split-brain).
- **Broadcast happens only after `COMMIT`.** No client can observe an uncommitted ball, and WS order equals commit order because the publisher is the same single writer that holds the lock in sequence.
- **Local-first fan-out.** `RedisBus.publish` dispatches to local sockets immediately, then publishes an envelope tagged with this worker's `origin`. Other workers deliver to their sockets when Redis echoes it; the publishing worker ignores its own echo. A client on the writer worker never waits on the Redis round trip.
- **Nothing slow runs inline.** Commentary LLM calls, summary calls and retention run after the response/publish; the ball frame is sent before any AI work begins.
- **Over scoring is inside the same transaction** as the over-ending ball, so points, totals and the ball are atomic: a client can never see the over end without the leaderboard being updated, or vice versa.
- **Innings-end handling:** pending predictions for overs that will never be bowled (innings ended early) are marked `void`; the ended over itself is scored from its actual run total first.

### Predicted runs bucket & scoring

- An over's runs = `SUM(balls.runs)` for `(match_id, cycle, innings, over)`, including wides, no-balls and byes/leg-byes.
- Buckets: `0-5` (≤ 5), `6-10` (6–10), `11+` (≥ 11).
- Points: exactly 10 for the exact bucket, 3 for an adjacent bucket (`0-5 ↔ 6-10`, `6-10 ↔ 11+`), 0 otherwise (`0-5` vs `11+` = 0).
- Leaderboard ordering: `points DESC, exact_hits DESC, scored_count DESC, name ASC, id ASC` with `DENSE_RANK()`.

### Prediction window rules (`predictionWindow`)

The window is a pure function of the committed match state, so it is identical on every worker and for every client:

| Match state | Open window |
|---|---|
| No delivery bowled in the current over yet (`deliveriesInOver == 0`) | Current over (`innings`, `floor(legalBalls / 6)`) |
| Mid-over, before the last over | Next over (`over + 1`) of the current innings |
| Mid-over of over 19, innings 1 | Innings 2, over 0 (the chase's first over) |
| Mid-over of over 19, innings 2 | **Closed** — until the cycle completes and a new innings 1 over 0 opens |

So window `N` opens mid-way through over `N-1` and **locks at the moment over N's first legal delivery is committed** by the same `FOR UPDATE` transaction that advances the state.

### How `POST /predictions` is serialized against balls

`submitPrediction` opens a transaction and runs `SELECT state, cycle FROM match_state WHERE match_id = $1 FOR SHARE`:

- `FOR SHARE` conflicts with the writer's `FOR UPDATE`, so a prediction either commits **before** a ball transaction or waits for it and then reads the **post-ball** state. A pick can never slip in against a stale window.
- Multiple fans predicting concurrently hold `FOR SHARE` together (no contention among readers).
- After the window check, `INSERT … ON CONFLICT (user_id, match_id, cycle, innings, over) DO NOTHING` enforces "one pick per fan per over"; a conflict returns `409 ALREADY_PREDICTED`, and a wrong/expired window returns `409 PREDICTION_LOCKED`.

---

## 4. Realtime protocol & delivery guarantees

Endpoint: `GET /ws?matchId=<id>&since=<seq>` (WebSocket upgrade handled by `server/server.ts` → `WsHub.handleUpgrade`).

### Connect / replay algorithm (`server/ws/hub.ts`)

1. Parse `matchId` (required) and optional `since` (non-negative integer). Invalid → complete the handshake then close with **`4400`**. Unknown match → **`4404`** (checked before the handshake completes so clients observe the close code).
2. Join the room **synchronously** before any `await`, with `buffer = []`. Any live event arriving during the next steps is queued, not lost.
3. Resolve the replay start: `since` if given, otherwise the current `last_seq` (live-only). Set `lastSentSeq = since`.
4. Send `hello {instance, matchId, seq, since}`.
5. Load retained balls with `seq > since` in ascending order and send them. `lastSentSeq` advances to the last replayed `seq`.
6. Switch from replay mode to live: set `lastSentSeq = max(lastSentSeq, lastReplayed)`, then flush buffered events:
   - `ball` events with `seq <= lastSentSeq` are **dropped** (already covered by replay);
   - remaining balls are sent in arrival order and advance `lastSentSeq`.
7. Live events now go straight out: a ball is sent only if `seq > lastSentSeq`, so delivery is strictly increasing, without duplicates, on every connection.

Why the buffer: without it, a ball committed between the replay query and the client going live would be lost (if queried before the commit) or duplicated (if queried after and also received live). Membership is registered before the query, so the only possible anomaly is duplication, which the high-water mark removes.

### Failure handling

| Condition | Behaviour |
|---|---|
| Client disconnects / reconnects | Client reconnects with `since = <highest seq received>` (backoff 0.5 s → 1 s → 2 s → 5 s); server replays the gap then goes live. The hook also resyncs via REST on reconnect, on tab focus, and polls every 4 s only while the socket is down |
| Slow consumer | Before every send the hub checks `ws.bufferedAmount`; above **1 MB** (or > 2000 buffered events during replay) it closes with **`1013`** ("reconnect with since"). Load shedding turns into a cheap reconnect + replay instead of unbounded server memory |
| Dead connection | Application-level `ping`/`pong` (client RTT badge) plus WS protocol ping every 30 s; clients that miss a heartbeat are terminated |
| Replay query failure | Close `1011`; the client reconnects with the same `since` |
| Redis unavailable | `RedisBus` logs throttled errors; local sockets on the publishing worker still get events, but cross-instance fan-out is degraded until Redis returns. Single-instance runs can use `LocalBus` |

### Server → client message types

`hello`, `ball` (flat), `commentary`, `prediction_window`, `prediction_result`, `leaderboard`, `chat`, `innings_summary`, `cycle`, `presence`, `pong`. Client → server: only `{"type":"ping","t":…}`; malformed or binary client frames are ignored.

**Presence** counts are per worker instance (the hub broadcasts its own rooms every 2 s). In single-instance mode that is the whole room; with `WEB_CONCURRENCY=2` each worker reports the clients it holds.

### REST fallback / contract

- `GET /api/matches/:id/balls?since=<seq>` returns the same flat ball objects (`WireBall`) with `seq > since` in ascending order (default `since=0`, `limit` up to 1000), independent of the WS.
- The initial HTML is server-rendered from Postgres (match summary, recent balls, recent chat, summaries), so first paint already has live data even before the socket opens.

---

## 5. Data model

```mermaid
erDiagram
  users ||--o{ predictions : places
  users ||--o{ chat_messages : sends
  users ||--o{ leaderboard_totals : accumulates
  users ||--o{ push_subscriptions : "reserved (unused)"
  matches ||--|| match_state : "current snapshot"
  matches ||--o{ balls : "append-only feed"
  matches ||--o{ predictions : "per cycle/innings/over"
  matches ||--o{ leaderboard_totals : "per fan"
  matches ||--o{ chat_messages : "last 200 kept"
  matches ||--o{ innings_summaries : "per innings"
  matches ||--o{ moderation_events : "audit"

  users {
    uuid id PK
    text email UK
    text password_hash
    text name
    text role "CHECK fan | admin"
    timestamptz created_at
  }
  matches {
    text id PK
    text name
    text team_a
    text team_b
    int overs_per_innings "default 20"
    timestamptz created_at
  }
  match_state {
    text match_id PK "FK matches"
    int cycle "1-based demo cycle"
    jsonb state "full MatchState"
    bigint last_seq "monotonic ball seq"
    timestamptz updated_at
  }
  balls {
    bigserial id PK
    text match_id FK
    bigint seq "UK(match_id, seq)"
    int cycle
    int innings
    int over "0-based"
    int ball_in_over "1-based legal ball"
    int legal_ball_no "1..120"
    text batter
    text non_striker
    text bowler
    int runs
    int bat_runs
    int extra_runs
    text extra_type "wide | noball | bye | legbye | null"
    bool is_legal
    bool is_wicket
    text wicket_type
    text dismissed
    int score_runs
    int score_wickets
    int legal_balls
    text commentary "filled async"
    text commentary_source "ai | fallback"
    timestamptz created_at
  }
  predictions {
    bigserial id PK
    uuid user_id FK
    text match_id FK
    int cycle
    int innings
    int over
    text bucket "CHECK 0-5 | 6-10 | 11+"
    text status "pending | scored | void"
    int runs
    int points
    timestamptz created_at
    timestamptz scored_at
  }
  leaderboard_totals {
    text match_id PK
    uuid user_id PK
    int points
    int exact_hits
    int near_hits
    int scored_count
    timestamptz updated_at
  }
  chat_messages {
    bigserial id PK
    text match_id FK
    uuid user_id FK
    text text
    timestamptz created_at
  }
  moderation_events {
    bigserial id PK
    text match_id
    uuid user_id
    text source
    text category
    timestamptz created_at
  }
  innings_summaries {
    bigserial id PK
    text match_id FK
    int cycle
    int innings
    jsonb facts
    text summary
    jsonb highlights "string[3]"
    text status "pending | ready | failed"
    timestamptz created_at
    timestamptz updated_at
  }
  push_subscriptions {
    bigserial id PK
    uuid user_id FK
    text endpoint UK
    text p256dh
    text auth
    timestamptz created_at
  }
```

### Design notes

- **`match_state.state` (JSONB) is the single source of truth for the in-progress game:** innings, runs, wickets, legal balls, deliveries in the current over, target, first-innings snapshot, per-batter stats (runs, balls, fours, sixes, dismissal), per-bowler stats (balls, runs, wickets), current striker/non-striker/bowler, last wicket, team totals. Reading or updating the entire state is one row read/write inside a transaction.
- **`balls` is the durable, append-only sequence:** every delivery is a row keyed by `(match_id, seq)`. It is the replay source for WS/REST, the source of truth for over-run totals at scoring time, and the join point for asynchronously generated commentary. `seq` never resets across cycles — only the `cycle` column increments.
- **`predictions` holds a unique key `(user_id, match_id, cycle, innings, over)`** so the "one prediction per fan per over" rule is enforced by the database, not application logic alone.
- **`leaderboard_totals`** is an incrementally maintained aggregate (upserted in the scoring transaction), so ranking never scans or re-aggregates `predictions`; `DENSE_RANK()` is computed over this compact table.
- **`innings_summaries`** is keyed `(match_id, cycle, innings)`, written as `pending` inside the innings-ending transaction with a `facts` JSONB snapshot, then updated to `ready` (or `failed`) by the async job. A crash between commit and job leaves a `pending` row rather than losing the innings end.
- **`moderation_events`** records who/what category/source (blocklist vs AI) was blocked — **not** the message text, so abusive content is not persisted.
- **Retention** (`server/services/retention.ts`, run after each completed cycle): keeps the current + previous cycle of `balls`, the last 200 chat messages, and the last 3 cycles of summaries. `leaderboard_totals` is never trimmed.

---

## 6. Domain rules (cricket engine)

`server/domain/cricket.ts` is pure (no I/O) and deterministic given `(state, outcome)`, which is why it is exhaustively unit-tested (24 tests) and reused by the simulator, the admin simulate endpoint and the tests.

- 20-over innings, 10 wickets, 6 legal balls per over.
- **Wide / no-ball:** +1 run (no-ball with bat = 5 total: 1 extra + 4 bat), **not** a legal ball → does not advance the over count or `ball_in_over`. Wides/no-balls never take wickets in this engine.
- **Bye / leg-bye:** 1 run, legal ball, no bat run.
- **Wickets** only on legal balls (the engine throws if a wicket is attached to a non-legal delivery; no runs are scored off a wicket); types `bowled`, `caught` (3 of 6), `lbw`, `stumped`; recorded against the bowler; next batter in from the batting order; innings ends at 10 wickets.
- **Strike rotation:** odd runs swap striker; at over end the strike swaps again.
- **Innings end:** 20 overs bowled, all out, or (2nd innings) target reached. Target = first-innings runs + 1.
- **Cycles:** when innings 2 ends (chase completed, tied, or defended), `cycleCompleted` is set and a fresh state is created; `cycle` increments; `seq` continues; all predictions/windows/summaries are cycle-scoped. The match loops forever.
- **Simulator** (`server/domain/simulator.ts`): phase-weighted outcome table — powerplay (overs 0–5), middle (6–14), death (15–19) — with realistic frequencies for dots, singles, boundaries, extras and wickets. `nextOutcome(state, rng)` takes an injectable RNG so tests are deterministic.

---

## 7. Chat, rate limiting & moderation

`POST /api/matches/:id/chat` (Bearer):

1. **Validate & normalize** (`chatService.ts`): trim, collapse whitespace; empty or > 300 chars → `400`.
2. **Rate limit first** (`rateLimit.ts`): key `krikbuzz:rl:chat:<matchId>:<userId>`, sliding 10 s window, **5 accepted attempts per fan per match**. Implemented as an atomic Redis Lua script over a sorted set (`ZREMRANGEBYSCORE`, `ZCARD`, `ZADD`, `PEXPIRE`); when throttled it returns the remaining wait and the API responds `429 RATE_LIMITED` with a `Retry-After` header and `retryAfterSeconds` in the body. Every attempt that reaches the check counts (allowed or later blocked by moderation), preventing a blocked-message flood from becoming a free LLM abuse channel. Falls back to an in-process window if Redis is unavailable.
3. **Moderation** (`moderation.ts`):
   - **Layer 1 (always, synchronous, zero cost):** normalized blocklist rules for `threat`, `sexual`, `hate`, `abuse`, `spam` (links, phone numbers, emails, DM/buy-now spam). Normalization lowercases and folds leetspeak (`1`→`i`, `0`→`o`, `3`→`e`, etc.) and collapses single-character obfuscation (`i.d.i.o.t` → `idiot`). Patterns are written so ordinary cricket banter ("terrible shot", "umpire is blind", "we are losing this", "drop the captain") passes.
   - **Layer 2 (optional, Gemini only):** ambiguous messages go to `moderateMessage` (JSON `{blocked, category}`, 2 s timeout). Model failure or invalid output means "not blocked by AI" — layer 1 remains authoritative.
   - A block writes a `moderation_events` audit row and returns **`422 MESSAGE_BLOCKED`** with a neutral message.
4. **Persist & broadcast:** insert into `chat_messages`, publish `chat` on the bus (reaches every instance), respond `201 {message}`.

The UI disables the composer during the cooldown and surfaces `422`/`429` messages inline (the earlier `429` is asserted in tests and the verifier).

---

## 8. AI layer & grounding guardrails

### Provider abstraction

`server/llm/types.ts` defines `LlmProvider`:

| Method | Used by | Gemini settings |
|---|---|---|
| `generateCommentary({ball})` | Commentary queue | JSON `{line}`, system prompt: one line ≤ 120 chars, use only payload facts, no invented numbers/players, no hashtags/URLs/emojis; 6 s timeout, temp 0.7, max 120 tokens |
| `generateSummary({facts})` | Summary job (G2) | JSON `{summary, highlights[3]}`, facts-only, no markdown; 7 s timeout, temp 0.4, max 400 tokens |
| `moderateMessage({text})` | Chat moderation layer 2 | JSON `{blocked, category}`; 2 s timeout, temp 0, max 60 tokens |
| `classifyAsk({question, intents})` | Ask router (fallback when heuristics miss) | JSON `{intent, answerable, batter?, bowler?, over?, innings?}` into a whitelist; 2.5 s timeout, temp 0, max 120 tokens |

- **Gemini 4 Hydrogen** (`server/llm/gemini.ts`): `@google/genai`, default model `gemini-4-hydrogen`, structured JSON via `responseMimeType: 'application/json'` + `responseJsonSchema`, `thinkingConfig.thinkingLevel` from `GEMINI_THINKING_LEVEL` (default `low`), and an `AbortController` timeout on every call. Any exception, timeout or parse error returns `null` → caller falls back deterministically.
- **Mock provider** (`server/llm/mock.ts`): used when `LLM_MODE=mock` or no `GEMINI_API_KEY`; returns deterministic templates / `null` for routing so the product behaves identically offline and in tests.
- **Provider selection** (`provider.ts`): `gemini` only when `LLM_MODE=gemini` (or unset with a key) **and** a key exists; otherwise mock (with a one-time warning if Gemini was requested without a key).

### Grounding guardrails — the core safety property

Every AI-originated string must pass `isGroundedText(text, allowedNumbers, {maxLength, allowNewlines?})` (`server/llm/validators.ts`) before it is shown or stored:

1. Must be a non-empty string within the length cap.
2. Must not contain URLs, `www.`, HTML-like tags, or code fences; newlines are rejected unless explicitly allowed (Ask allows them).
3. **Numeric grounding:** every numeric token in the output (`/\d+(?:\.\d+)?/g`) must exist in the `allowedNumbers` set derived from the *source facts* (`numberSetFromValues`). One invented score, milestone, run rate or stat → whole output rejected.

| Feature | Allowed numbers come from | On rejection / failure |
|---|---|---|
| Ball commentary | That ball's wire payload (runs, bat runs, extras, score, overs, seq, etc.) | Deterministic `fallbackCommentary(ball)` |
| Innings summary | The innings `facts` object (runs, wickets, overs, run rate, top batter/bowler stats, boundaries, extras, dots, result) | Deterministic `fallbackSummary(facts)` |
| Ask answer | Stored facts (state, player stats, summaries, leaderboard, recent balls) + derived values (overs string, run rate, balls left, runs needed, required rate, window display over) + explicit extras | Canonical refusal if ungrounded |

### Commentary pipeline (never blocks the feed)

- After the ball is committed and broadcast, `enqueueCommentary` pushes a job into an in-process queue (max concurrency 2, max depth 20, max age 8 s).
- If the queue is backlogged or the oldest job waited > 8 s, the template is persisted immediately and no LLM call is made for that ball.
- When a job finishes, the line is validated, written to `balls.commentary` / `commentary_source`, and published as a `commentary` event (keyed by `seq`). Clients patch the matching ball in place; if the ball frame is still on screen before the line arrives, the line appears when the `commentary` frame lands.
- Result: the ball feed latency is independent of AI latency and failover from AI to template is silent.

### Summary pipeline (G2)

- The innings-ending ball transaction inserts a `pending` `innings_summaries` row containing `InningsFacts` (innings, teams, runs, wickets, overs, run rate, target/first-innings runs, top batter, top bowler, fours, sixes, extras, dots, result text).
- After commit, `enqueueSummaryJob` runs `processSummaryJob`: Gemini (if configured) → validate summary (≤ 380 chars) and **exactly 3 highlights** (each ≤ 160 chars) against the facts' numbers → else grounded template. Persist `ready` + publish `innings_summary` to all instances. Errors mark the row `failed` without throwing.
- The UI lists summaries in the "Innings summaries" section; the REST endpoint `GET /api/matches/:id/summaries` exposes the same data.

### Ask the match pipeline

1. Load facts for the match (current state, last 4 summaries, top 5 leaderboard, last 8 balls). Unknown match → 404.
2. **Deterministic fast path** (`detectDeterministicRoute`): explicit unsupported topics (predictions of future outcomes, other matches, real-world trivia…) → canonical refusal; otherwise keyword patterns for each whitelisted intent and known player names → route.
3. If no deterministic route and Gemini is active: `classifyAsk` may map the question to one whitelisted intent (anything `unsupported`, `answerable: false` or outside the whitelist → refusal).
4. `render(route, facts)` builds the answer text from stored facts only.
5. `finalize`: the numeric grounding gate described above; failure → canonical refusal.
6. Canonical refusal text: _"I can only answer from the stored data for this match — the live score, player stats, overs, predictions and results. I can't answer that."_

Because the LLM never writes Ask answers in this design (it can only choose a whitelisted fact-rendering function), the worst case for an adversarial Gemini classification is a wrong-but-grounded fact or a refusal — never a fabricated stat.

---

## 9. Simulator loop & single-leader election

`server/services/simulatorLoop.ts` keeps match `demo` alive forever, also with multiple workers:

- **Leader lease (Redis):** `krikbuzz:sim:leader` holds a random loop id with a 3 s TTL, renewed every 1 s by a Lua script that renews if still the owner or atomically acquires with `SET NX PX`. Only the lease holder ticks. Workers wait up to 1.5 s for Redis at boot; if Redis is reconnecting they keep their last known leadership state (using the `FOR UPDATE` + `UNIQUE(seq)` safety net) rather than all workers claiming the loop.
- **No Redis:** only cluster worker 0 runs the loop (`KB_WORKER_INDEX`), or the sole process in single mode.
- **Cadence:** target `SIM_TARGET_MS` (default 2000 ms), compensated for tick work time (measure processing time and reduce the next delay), clamped to [500, 2300] ms so **consecutive balls are always < 3 s apart**, satisfying "≥ 1 ball every 3 s". Ticks never overlap (the next timer is set after the previous tick settles).
- **Boot/stall catch-up:** if the newest ball is older than 3 s at startup or after an error stall, a ball is bowled immediately.
- **Errors** back off 1 s and retry; the loop never terminates.

---

## 10. Multi-instance scaling (G1) & the road to 100k fans

### What is implemented and verified

```
                 ┌─────────────────────────┐
   clients ─────▶│ cluster primary (SCHED_RR)│  round-robin accept on every OS
                 └───────┬─────────┬───────┘
                ┌────────▼───┐ ┌───▼────────┐
                │ worker #0  │ │ worker #1  │   each: Next.js + WS hub + simulator loop
                │  WS hub    │ │  WS hub    │
                └──┬──────┬──┘ └──┬──────┬──┘
                   │      │       │      │
        publish ───┘      └─ Redis pub/sub ─┘───▶ delivers to every worker's room
        (one writer)         krikbuzz:events
                   │                    │
                   ▼                    ▼
             PostgreSQL           Redis lease / rate limits
```

- **Event bus:** `RedisBus` publishes each event once to `krikbuzz:events`; every worker's hub fans it out to its own local sockets. `publish` dispatches locally first so the committing worker's clients skip the Redis hop.
- **Single simulator writer:** the Redis lease elects one ticker cluster-wide; `FOR UPDATE` on `match_state` serializes it against admin `simulate` calls on any worker; `seq` stays strictly increasing.
- **Shared rate limit:** chat counters live in Redis, so the 5-per-10 s limit holds across workers.
- **Round-robin accept:** with `WEB_CONCURRENCY>1`, the primary sets `cluster.schedulingPolicy = SCHED_RR` before forking so connections distribute evenly on Windows too (Windows otherwise defaults to `SCHED_NONE`, which can pile all sockets onto one worker). The primary restarts exited workers.
- **Verified locally** (see README): 12 WS clients split 6/6 across both workers, all receiving the same 4 balls; `verify:live` 44/44 against the 2-worker cluster; 50-client load test 350/350 deliveries, 0 dupes/gaps.

### What changes at 100k concurrent fans (honest capacity plan)

The current design already avoids the classic bottlenecks: there are **no per-client DB reads** on the live path, no per-event DB writes beyond the single ball transaction, no per-ball aggregation queries (totals are maintained incrementally), and backpressure is bounded (`bufferedAmount` → `1013` → reconnect + replay). To get from local verification to 100k concurrent sockets:

1. **Hub tier:** ~10k–50k mostly-idle sockets per Node process is realistic, so 100k fans need roughly 2–10 WS-capable nodes (or fewer, larger nodes) behind a TCP/WS-aware load balancer. No sticky sessions are required: any worker can serve any socket because all state is in Postgres/Redis and replay works from any worker.
2. **Pub/sub fan-out cost:** one global channel means every worker receives every match's events. That is trivial for one match; with many concurrent matches, switch to per-match channels (`krikbuzz:ev:<matchId>`) and have a hub subscribe only to rooms it actually hosts (ref-counted subscribe/unsubscribe).
3. **Redis:** events are tiny and infrequent (one every ~2 s per match), so a single Redis handles this easily; rate-limit Lua and the lease are the only writes. For much higher chat volume, move rate-limit keys to Redis Cluster / a sharded limiter.
4. **Presence:** currently per-worker counts. For a global count, publish deltas to a Redis hash (or HyperLogLog) and fan out aggregated counts, or drop the global total and show "watching now" per shard.
5. **Postgres:** matches the write rate of one row update + one insert every ~2 s per live match; read replicas or a cache for `/api/matches/:id` and leaderboard snapshots would handle huge REST read fan-out. The top-10 leaderboard is already computed once per scoring event and broadcast, rather than queried per client.
6. **Socket efficiency:** permessage-deflate is disabled (CPU), JSON is serialized once per event per worker, and the hub only stringifies each event once per room. If socket write throughput becomes the limit, the next step is a native WebSocket server (e.g. uWebSockets.js) behind the same protocol, not a protocol change.
7. **AI cost/latency at scale:** commentary and summaries are per-ball/per-innings, not per-fan, and already off the broadcast path; add a small worker-level queue/rate budget if Gemini quotas matter, and cache the template path as the worst case.

---

## 11. Security model

| Concern | Control |
|---|---|
| Password storage | `bcryptjs`, cost 10; passwords never returned or logged |
| Sessions | JWT HS256 (`jose`), 7-day expiry, secret ≥ 32 chars from `JWT_SECRET`; signature + algorithm + expiry verified on every protected request |
| Role enforcement | `withAuth` / `withAdmin` wrappers on route handlers; fan tokens receive `403 FORBIDDEN` on `simulate`; signup always creates `fan` |
| Input validation | Zod schemas + manual checks for `since`/`limit`; bounded lengths (chat ≤ 300, question ≤ 300, WS payload ≤ 16 KB) |
| SQL injection | Parameterized queries everywhere (no string interpolation of user input) |
| Abuse / spam | Redis sliding-window chat limit, blocklist + optional AI moderation, `Retry-After` on 429 |
| WS abuse | `since` integer validation, room membership only for existing matches, 1 MB buffered-amount cap → `1013`, 30 s heartbeat, malformed frames ignored |
| Secrets | `.env` is git-ignored; only `.env.example` is committed; no API keys in client bundles (all AI calls are server-side) |
| PII in moderation | Blocked message text is not stored; only category/source audit metadata |
| Headers / transport | Behind a TLS-terminating reverse proxy in production (HTTPS + WSS on the same origin) |

Known gaps for a public internet launch: no CSRF concern (Bearer tokens in `localStorage`, not cookies), no IP-level rate limiting, no refresh-token rotation, no bot protection on signup/login — acceptable for this MVP scope and easy to add at the proxy/edge.

---

## 12. Trade-offs & decisions

| Decision | Alternative considered | Why this choice |
|---|---|---|
| **Custom Node server + raw `ws`** instead of Next.js-only / serverless | Pusher/Ably/Socket.IO; Vercel serverless + hosted realtime | The brief requires a raw WS endpoint at `/ws` plus an always-on simulator, which serverless functions cannot provide. A single Node process serving Next + `ws` on one port is simple, same-origin (no CORS/WSS mixed content), and deployable on any VPS/PaaS that runs a long-lived process |
| **PostgreSQL for everything** (state + feed + leaderboard + chat + summaries) | Redis Streams for the feed; MongoDB; separate time-series DB | One transactional store gives atomic ball + prediction scoring + leaderboard updates with straightforward constraints (`UNIQUE(match_id, seq)`, `UNIQUE(user_id, match_id, cycle, innings, over)`). The hot path is tiny (2 s per ball) so Postgres is not the bottleneck |
| **`match_state` row lock (`FOR UPDATE`) as the single writer** | Application mutex / Redis lock / optimistic concurrency with version check | A DB row lock is correct across processes by construction, survives restarts, and needs no extra infrastructure. Optimistic retries add complexity for a single-row hot path with a 2 s cadence |
| **`FOR SHARE` for prediction submissions** | Check-then-insert without lock; advisory locks | Shares the same lock as the writer: readers don't block each other but cannot observe a pre-ball window while a ball commit is in flight, eliminating the "predicted after the over started" race cleanly |
| **Monotonic `seq` + `since` replay + buffer-before-live** | Timestamp cursors; pub/sub-only fire-and-forget; sequence numbers per over | Timestamps are ambiguous and clock-dependent; `seq` is a durable total order. The join-room-first + high-water-mark algorithm makes "no duplicates, no gaps" provable even under concurrent commit/replay |
| **Redis pub/sub for multi-instance fan-out** with graceful `LocalBus` fallback | Postgres `LISTEN/NOTIFY`; Redis Streams | Pub/sub is a good fit for ephemeral realtime events (fire-and-forget to all instances) and keeps Postgres free for durable writes; `LocalBus` keeps tests and single-process dev zero-dependency. Missed pub/sub messages are recovered by WS replay from Postgres, so at-most-once bus delivery is fine |
| **Redis lease for the simulator** + DB lock safety net | Run the simulator in a single dedicated process; leader election via advisory lock | Keeps deployment as one process type; lease prevents duplicate ticks while `FOR UPDATE`/`UNIQUE` guarantee correctness if the lease ever splits |
| **Grounding by numeric-whitelist validation + template fallbacks** | Trust the model with a strong prompt; post-hoc human review; RAG with citations | A deterministic check ("every number must exist in the input facts") is cheap, testable, and blocks the highest-risk hallucination class (invented stats) at zero latency cost. Templates guarantee the product never depends on AI availability |
| **LLM only classifies Ask; answers are rendered from facts** | Let the LLM write free-form answers over facts | The intent whitelist + fact renderer + final numeric gate makes fabricated answers structurally impossible; deterministic fast path answers common questions in < 50 ms without network calls |
| **Moderation: blocklist first, AI second** | AI-only moderation; blocklist-only | The blocklist is instant, free, deterministic, unit-tested and handles obvious abuse; AI catches paraphrased abuse that slips past it. Banter-safe patterns avoid over-blocking cricket frustration |
| **In-memory commentary queue (concurrency 2, depth 20, stale 8 s)** | Synchronous LLM call before broadcast; durable job queue | Synchronous calls would couple feed latency to the LLM. A bounded in-process queue with template-on-backlog keeps every ball commented and the feed fast under normal operation. Downside: if the process dies while a job is queued, that ball's line is not generated (the ball itself is safely committed with `commentary = NULL`); a startup sweep could backfill templates but is not implemented |
| **Async summary job with a `pending` DB row** | Generate summary inside the ball transaction | Keeps the ball transaction short while making the innings-end event durable; a failed job is visible as `failed` rather than silent |
| **Retention (2 ball cycles, 200 chat, 3 summary cycles)** | Unbounded history | Keeps the database tiny on free tiers while preserving everything the live product and leaderboard need; leaderboard totals are never trimmed |
| **SSR initial snapshot + WS live + REST fallback** | Pure client-side fetching | First paint contains live data (good on slow mobile networks); WS gives realtime; REST resync/polling covers proxies that block WS |
| **JWT in `localStorage`** | httpOnly cookies | Simplest cross-origin-friendly Bearer flow matching the brief's `{token, user}` contract; trade-off is XSS exposure, mitigated by React escaping and no `dangerouslySetInnerHTML` |

---

## 13. Failure modes & resilience summary

| Failure | Effect | Recovery |
|---|---|---|
| Postgres briefly unavailable at boot | Server retries schema/seed 20× at 1 s intervals | Boot succeeds once Postgres is up; otherwise exits non-zero |
| Redis not configured (`REDIS_URL` empty) | `LocalBus`, in-process chat rate limits, single/worker-0 simulator | Full functionality inside one process (tests/dev). Not intended for multi-instance |
| Redis configured but unreachable | Each worker keeps serving Next.js + local WS sockets; chat rate limiting falls back to in-process memory (per worker); the simulator waits for Redis because no worker holds the lease (if a worker already held it, it keeps its last-known role) | Everything resumes automatically when Redis returns; until then no balls are committed, and clients replay the gap via `since` after recovery. `FOR UPDATE` + `UNIQUE(seq)` keep the feed correct through any lease flap |
| Worker crash | Cluster primary respawns it after 500 ms | Clients reconnect to a healthy worker with their `since` cursor and replay the gap |
| Slow/stalled client | Buffered amount > 1 MB → close `1013` | Client reconnects with `since=<lastSeq>` and replays |
| Gemini timeout/error/bad JSON/ungrounded output | Caller gets `null`/rejection | Deterministic grounded template (commentary, summary) or layer-1-only moderation / canonical refusal (Ask) |
| Summary job crash after commit | `innings_summaries` row remains `pending` | Visible state; can be retried/rebuilt from ball data (`facts` snapshot is stored in the row) |
| Prediction at the over boundary | Depends on commit order | Decided by the `FOR SHARE` vs `FOR UPDATE` lock: accepted only if committed before the over's first legal ball |

---

## 14. Future work (explicitly not part of this submission)

- **Bonus features:** web-push notifications for wickets (table `push_subscriptions` reserved, VAPID env placeholders present), PWA offline scorecard (service worker + cache), voice Ask (Web Speech API).
- Aggregate presence across instances; per-match Redis channels; Redis-backed distributed commentary/summary workers; Ask rate limiting/token budget for paid LLM keys; refresh-token rotation; IP-level edge limits.
