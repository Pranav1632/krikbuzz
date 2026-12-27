# Architecture - Krikbuzz

This document explains how Krikbuzz is put together as built today: the runtime topology, the real-data pipelines (Cricbuzz live scores + cricket news desk), the interactive demo match hot path, the data model and locking rules, the AI provider and grounding guardrails, the light frontend, the bonus PWA/push/voice features, deployment artifacts, scaling and trade-offs. For the product summary and roadmap see [`README.md`](./README.md).

---

## 1. Goals & constraints

| # | Requirement | Architectural consequence |
|---|---|---|
| M1 | Auth with fan/admin roles | Stateless JWT (HS256, 7 days) verified on every request; role checks on the server (`withAuth`, `withAdmin`), never trusted from the client |
| M2 | Live ball-by-ball, REST + **raw** WS | Custom Node HTTP server hosts Next.js **and** a `ws` server on `/ws`; an always-on simulator keeps match `demo` alive (default 45 s/ball; `SIM_TARGET_MS=2000` for the strict <= 3 s cadence) |
| M3 | Reconnect replay with no dupes/gaps | Monotonic `seq` per match; WS `since` cursor; replay-then-live buffering; DB replay; client dedupe |
| M4 | Predictions + live leaderboard | One writer for match state, prediction window derived from that state, scoring inside the ball transaction |
| M5 | Realtime chat + rate limit + AI moderation | Sliding-window limiter in Redis (Lua), two-layer moderation, `422` on block, `429` + `Retry-After` on limit |
| M6 | Grounded AI that never blocks the feed | AI work runs **after** commit on async queues/batches; deterministic templates are the fallback; every model output passes validators; Ask renders answers only from stored facts |
| G1 | Scale WS across 2 instances | Redis pub/sub bus for broadcast, Redis leader lease for the single simulator writer, Redis for shared rate limiting, Node `cluster` with round-robin accept |
| G2 | AI innings summary + 3 highlights | Summary job triggered by the innings-ending ball, stored in `innings_summaries`, broadcast as `innings_summary` |
| Bonus | Push notifications for wickets, PWA offline scorecard, voice Ask | VAPID web push (server + SW + hook + bell UI), custom service worker + localStorage snapshot restore, Web Speech API mic + read-aloud |
| New | Real live scores + real news on a white editorial portal | Cricbuzz flight-JSON parser + polled `SingleFlightCache` + circuit breaker + Postgres snapshot; news scrape -> AI/fallback -> categories in Postgres; light Next.js pages |

**Non-goals for this round:** betting/odds, fantasy, payments, full-season archives, multi-language UI, native apps, and interactive predictions/chat on real upstream matches (planned - see section 14).

---

## 2. System overview

```mermaid
flowchart LR
  subgraph Client["Browser (portal, demo match centre, real match page, installable PWA)"]
    UI["React 19 client components"]
    Hook["useMatchStream<br/>WS + reconnect + since cursor"]
    SW["Service worker<br/>shell cache + push handler"]
    SSR["SSR pages<br/>app/page.tsx, app/match/*"]
  end

  subgraph Node["Custom Node server - 1..N workers (cluster, WEB_CONCURRENCY)"]
    Next["Next.js 16 App Router<br/>SSR/RSC + REST route handlers"]
    Hub["WS Hub /ws<br/>rooms + replay buffer + dedupe"]
    Sim["Simulator loop<br/>(only Redis lease holder ticks)"]
    Live["Live poller<br/>Cricbuzz live scores"]
    News["News poller<br/>scrape -> AI desk -> DB"]
    Svc["Domain services<br/>ball · prediction · chat · ask · commentary<br/>summary · moderation · push · live · news"]
    Bus["EventBus<br/>Redis pub/sub or LocalBus"]
  end

  subgraph Ext["External services"]
    PG[("PostgreSQL 16<br/>users · matches · match_state · balls<br/>predictions · leaderboard_totals · chat_messages<br/>innings_summaries · push_subscriptions<br/>live_matches · news_articles")]
    RD[("Redis 7<br/>pub/sub · rate-limit ZSET<br/>simulator lease")]
    Up["Cricbuzz (live scores, scorecards, news)<br/>ESPNcricinfo RSS"]
    LLM["Plan2API gateway<br/>gemini/gemini-4-hydrogen-xhigh<br/>(optional, LLM_MODE=mock by default)"]
  end

  SSR -->|"direct SQL at request time"| PG
  UI --> Hook
  Hook <-->|"raw WebSocket ws://host/ws?matchId=&since="| Hub
  UI -->|"REST: /api/auth, /api/matches/*, /api/live/*, /api/news, /api/push/*"| Next
  UI --> SW
  Next --> Svc
  Svc --> PG
  Svc -->|"post-commit events"| Bus
  Bus -->|"local + remote fan-out"| Hub
  Hub --> Hook
  Sim --> Svc
  Sim <-->|"lease key"| RD
  Bus <-->|"channel krikbuzz:events"| RD
  Svc -->|"rate-limit Lua"| RD
  Live -->|"poll every 2.5 s"| Up
  News -->|"poll every 10 min"| Up
  Live --> PG
  News --> PG
  Svc -.->|"async commentary / summary / moderation / Ask routing / news analysis"| LLM
```

At runtime there is **one process tree**:

1. `server/server.ts` boots the database schema + seed (with retries), prepares Next.js, starts the WS hub, the simulator loop, the Cricbuzz live poller and the news poller, then listens on `PORT`.
2. HTTP requests that are not `/ws` upgrades go to Next.js (SSR pages + REST route handlers).
3. `/ws` upgrades go to the WS hub in the same process - no separate WebSocket port or service.
4. With `WEB_CONCURRENCY=2`, a cluster primary forks two identical workers; each has its own Next.js instance, WS hub, simulator loop and pollers, all coordinating through Postgres + Redis (pollers are effectively single-leader through cache/DB upserts; the simulator uses a strict Redis lease).

### Directory map

| Path | Role |
|---|---|
| `app/page.tsx` | Server-rendered portal home: live scores, news desk, demo sidebar card (loads from the same cached services as the JSON API) |
| `app/match/demo/page.tsx` | Server-rendered demo Match Centre loader (Postgres snapshot + recent chat) |
| `app/match/[id]/page.tsx` | Server-rendered real Cricbuzz match page (`/match/demo` redirects to the demo page) |
| `app/api/**/route.ts` | REST handlers: health, auth, matches + simulate/predictions/chat/ask/leaderboard/summaries, live matches, news, metrics, push |
| `app/manifest.ts`, `app/icon.svg`, `public/sw.js`, `public/icons/*` | PWA manifest, icons, service worker |
| `components/` | Portal (`SiteHeader`, `SiteFooter`, `BrandLogo`, `SectionTitle`, `HomeLiveScores`, `HomeNews`, `DemoMatchCard`), demo Match Centre (`MatchCentre`, `Header`, `Scoreboard`, `BallFeed`, `Summaries`, `PredictionPanel`, `Leaderboard`, `ChatPanel`, `AskPanel`, `AuthModal`, `OfflineBanner`, `PwaProvider`), real match (`RealMatchClient`) |
| `hooks/useMatchStream.ts`, `hooks/usePushNotifications.ts` | WS lifecycle/reconnect/since/dedupe/REST resync/offline snapshot; push permission + subscribe flow |
| `lib/` | `api.ts` (client + server-safe fetchers), `format.ts`, `offline.ts`, `portal-types.ts`, `types.ts` |
| `server/server.ts` | Custom HTTP server, upgrade routing, cluster boot, graceful shutdown |
| `server/ws/hub.ts` | Room management, upgrade validation, replay buffer, fan-out, heartbeat, presence |
| `server/bus.ts` | `EventBus`: `RedisBus` (pub/sub) and `LocalBus` (single process / tests) |
| `server/domain/cricket.ts`, `simulator.ts`, `teams.ts` | Pure rules engine, weighted outcome generator, demo teams/squads |
| `server/services/*` | Ball writer, match queries, predictions, chat, rate limit, moderation, commentary, summaries, Ask, push, simulator loop, live, news, seed, retention |
| `server/live/cache.ts` | `SingleFlightCache` + `CircuitBreaker` + hardened `fetchText` |
| `server/providers/cricbuzz.ts` | Cricbuzz flight-JSON decoder, live/scorecard/commentary/news parsers + fetchers, ESPN RSS parser |
| `server/llm/*` | `LlmProvider` interface, Plan2API provider, mock provider, news analysis helpers, grounding validators, deterministic templates |
| `server/schema.ts` | Full idempotent SQL schema |
| `deploy/` | Production compose, Caddyfile, env template, Oracle setup guide |
| `scripts/` | `build-server.mjs`, `migrate.ts`, `seed.ts`, `verify-live.ts` (44 contract checks), `loadtest-realtime.ts`, `smoke-llm.ts`, `probe-feeds.ts` |
| `tests/` | Vitest suites: api (19), cricbuzz (19), domain (24), live-cache (9), llm (61), news-desk (9), push (7), ws (9) = **157 tests** |

---

## 3. Lifecycle of a demo delivery (the hot path)

```mermaid
sequenceDiagram
  autonumber
  participant Sim as Simulator leader (or admin POST /simulate)
  participant PG as PostgreSQL
  participant Bus as EventBus (Redis)
  participant HubA as WS Hub - instance A
  participant HubB as WS Hub - instance B
  participant C as Fans

  Sim->>PG: BEGIN
  Sim->>PG: SELECT cycle, state, last_seq FROM match_state WHERE match_id=$1 FOR UPDATE
  Note over Sim: nextOutcome(state, rng) -> applyBall(state, outcome)<br/>pure rules engine: runs, extras, strike, wickets, innings/cycle flags
  Sim->>PG: INSERT INTO balls (match_id, seq, ...) - UNIQUE(match_id, seq)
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
  Sim-->>Sim: (async) enqueueCommentary(ball) - never awaited by commit/broadcast
  Sim-->>Sim: (async) enqueueSummaryJob(facts) when innings ended
  Sim-->>Sim: (async) wicket push notification when isWicket
  Sim-->>Sim: (async) runRetention + cycle event when cycle completed
```

Key properties:

- **One writer, one transaction per ball.** `SELECT ... FOR UPDATE` on the single `match_state` row serializes the simulator leader, any admin `simulate` call, and any other writer. `seq = last_seq + 1` is decided inside the lock; `UNIQUE (match_id, seq)` makes duplicate or reordered ball rows impossible even if two writers ever raced.
- **Broadcast happens only after `COMMIT`.** No client can observe an uncommitted ball, and WS order equals commit order.
- **Local-first fan-out.** `RedisBus.publish` dispatches to local sockets immediately, then publishes an envelope tagged with this worker's `origin`. Other workers deliver to their sockets when Redis echoes it; the publishing worker ignores its own echo.
- **Nothing slow runs inline.** Commentary LLM calls, summary calls, push delivery and retention run after the response/publish.
- **Over scoring is inside the same transaction** as the over-ending ball, so points, totals and the ball are atomic.
- **Innings-end handling:** pending predictions for overs that will never be bowled are marked `void`; the ended over itself is scored first.

### Predicted runs bucket & scoring

- An over's runs = `SUM(balls.runs)` for `(match_id, cycle, innings, over)`, including wides, no-balls and byes/leg-byes.
- Buckets: `0-5` (<= 5), `6-10` (6-10), `11+` (>= 11).
- Points: exactly 10 for the exact bucket, 3 for an adjacent bucket (`0-5` <-> `6-10`, `6-10` <-> `11+`), 0 otherwise.
- Leaderboard ordering: `points DESC, exact_hits DESC, scored_count DESC, name ASC, id ASC` with `DENSE_RANK()`.

### Prediction window rules (`predictionWindow`)

The window is a pure function of the committed match state, identical on every worker and client:

| Match state | Open window |
|---|---|
| No delivery bowled in the current over yet (`deliveriesInOver == 0`) | Current over (`innings`, `floor(legalBalls / 6)`) |
| Mid-over, before the last over | Next over (`over + 1`) of the current innings |
| Mid-over of over 19, innings 1 | Innings 2, over 0 (the chase's first over) |
| Mid-over of over 19, innings 2 | **Closed** - until the cycle completes and a new innings 1 over 0 opens |

Window `N` opens mid-way through over `N-1` and **locks the instant over N's first legal delivery is committed** by the same `FOR UPDATE` transaction that advances state.

`POST /predictions` opens a transaction and reads `SELECT state, cycle FROM match_state WHERE match_id = $1 FOR SHARE`: it either commits before a ball transaction or waits and reads the post-ball state. Multiple fans predict concurrently together; `INSERT ... ON CONFLICT (user_id, match_id, cycle, innings, over) DO NOTHING` enforces one pick per over (`409 ALREADY_PREDICTED`), a wrong/expired window returns `409 PREDICTION_LOCKED`.

---

## 4. Realtime protocol & delivery guarantees

Endpoint: `GET /ws?matchId=<id>&since=<seq>` (upgrade handled by `server/server.ts` -> `WsHub.handleUpgrade`).

### Connect / replay algorithm (`server/ws/hub.ts`)

1. Parse `matchId` (required) and optional `since` (non-negative integer). Invalid -> complete handshake then close **`4400`**. Unknown match -> **`4404`** (checked before the handshake completes).
2. Join the room **synchronously** before any `await`, with `buffer = []`. Live events during replay are queued, not lost.
3. Resolve replay start: `since` if given, otherwise the current `last_seq` (live-only). Set `lastSentSeq = since`.
4. Send `hello {instance, matchId, seq, since}`.
5. Load retained balls with `seq > since` ascending and send them; `lastSentSeq` advances to the last replayed `seq`.
6. Switch to live: set `lastSentSeq = max(lastSentSeq, lastReplayed)`, then flush buffered events, dropping `ball` frames with `seq <= lastSentSeq`.
7. Live events now go straight out: a ball is sent only if `seq > lastSentSeq`.

### Failure handling

| Condition | Behaviour |
|---|---|
| Client disconnects / reconnects | Client reconnects with `since = <highest seq received>` (backoff 0.5 s -> 1 s -> 2 s -> 5 s); server replays the gap then goes live. The hook also resyncs via REST on reconnect/focus and polls while the socket is down |
| Slow consumer | Before every send the hub checks `ws.bufferedAmount`; above **1 MB** (or > 2000 buffered events during replay) it closes with **`1013`** |
| Dead connection | Application-level `ping`/`pong` (client RTT badge) plus WS protocol ping every 30 s |
| Replay query failure | Close `1011`; client reconnects with the same `since` |
| Redis unavailable | Local sockets on the publishing worker still get events; cross-instance fan-out is degraded until Redis returns |

### Server -> client message types

`hello`, `ball` (flat), `commentary`, `prediction_window`, `prediction_result`, `leaderboard`, `chat`, `innings_summary`, `cycle`, `presence`, `pong`. Client -> server: only `{"type":"ping","t":...}`.

**Presence** counts are per worker instance (broadcast every 2 s). With `WEB_CONCURRENCY=2` each worker reports the clients it holds.

### REST fallback

`GET /api/matches/:id/balls?since=<seq>` returns the same flat ball objects (`WireBall`) with `seq > since` ascending (default `since=0`, `limit` up to 1000). Demo pages are server-rendered from Postgres (match snapshot, recent balls, chat, summaries), so first paint has live data before the socket opens.

Real matches (`/match/[id]`) do **not** use `/ws` yet: `HomeLiveScores` polls `/api/live/matches` every 8 s, `RealMatchClient` polls `/api/live/matches/:id` every 10 s, `HomeNews` refreshes every 5 min - all only while the tab is visible, served from the in-memory cache.

---

## 5. Data model

```mermaid
erDiagram
  users ||--o{ predictions : places
  users ||--o{ chat_messages : sends
  users ||--o{ leaderboard_totals : accumulates
  users ||--o{ push_subscriptions : registers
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
    text source "ai | fallback"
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
  live_matches {
    text id PK "cb-<cricbuzzId>"
    text source "cricbuzz"
    text source_id
    text state
    text status
    jsonb payload "list-row snapshot"
    jsonb detail "latest detail snapshot (nullable)"
    bigint change_seq
    timestamptz last_changed_at
    timestamptz updated_at
  }
  news_articles {
    bigserial id PK
    text source "cricbuzz | espncricinfo"
    text external_id "UK(source, external_id)"
    text title
    text excerpt
    text summary
    text category "7 fixed categories"
    jsonb tags
    text ai_status "pending | ai | fallback"
    text url
    text image_url
    text context
    text story_type
    text published_label
    timestamptz published_at
    timestamptz created_at
    timestamptz updated_at
  }
```

### Design notes

- **`match_state.state` (JSONB) is the single source of truth for the in-progress demo game:** innings, runs, wickets, legal balls, deliveries in the current over, target, first-innings snapshot, per-batter/bowler stats, striker/non-striker/bowler, last wicket. Reading or updating the whole state is one row read/write inside a transaction.
- **`balls` is durable and append-only:** replay source for WS/REST, source of truth for over-run totals, join point for async commentary. `seq` never resets across cycles - only `cycle` increments.
- **Retention** (`server/services/retention.ts`, after each completed cycle): keeps the current + previous cycle of `balls`, the last 200 chat messages, the last 3 cycles of summaries; `leaderboard_totals` is never trimmed.
- **`live_matches`** mirrors the Cricbuzz list after every poller cycle and stores the latest fetched `detail` per match. It is the durable fallback when the poller/cache is cold or upstream is down.
- **`news_articles`** is the news desk store: unique `(source, external_id)`, `ai_status` drives the analysis queue (`pending` -> `ai` | `fallback`). Rows survive restarts and are served fastest by `(category, published_at DESC)` and `(published_at DESC)` indexes.
- **`moderation_events`** records who/what category/source was blocked - **not** the message text.

---

## 6. Domain rules (cricket engine)

`server/domain/cricket.ts` is pure and deterministic given `(state, outcome)`; it is unit-tested (24 tests) and reused by the simulator, the admin simulate endpoint and tests.

- 20-over innings, 10 wickets, 6 legal balls per over.
- **Wide / no-ball:** +1 run (no-ball with bat = 5 total: 1 extra + 4 bat), **not** a legal ball. Wides/no-balls never take wickets in this engine.
- **Bye / leg-bye:** 1 run, legal ball, no bat run.
- **Wickets** only on legal balls (no runs off a wicket); types `bowled`, `caught`, `lbw`, `stumped`; credited to the bowler; next batter in; innings ends at 10 wickets.
- **Strike rotation:** odd runs swap striker; at over end strike swaps again.
- **Innings end:** 20 overs, all out, or (2nd innings) target reached (first-innings runs + 1).
- **Cycles:** when innings 2 ends, a fresh state is created, `cycle` increments, `seq` continues; all predictions/windows/summaries are cycle-scoped. The match loops forever.
- **Simulator** (`server/domain/simulator.ts`): phase-weighted outcome table - powerplay (overs 0-5), middle (6-14), death (15-19); `nextOutcome(state, rng)` accepts an injectable RNG so tests are deterministic.

---

## 7. Real data pipelines

### 7.1 Live scores (`server/services/liveService.ts`, `server/providers/cricbuzz.ts`, `server/live/cache.ts`)

```
startLivePoller()  ── every LIVE_POLL_MS (2500 ms) ──► fetchCricbuzzLive()
                                                          │  GET /cricket-match/live-scores
                                                          │  decodeFlight() -> extractFlightJson() -> parseLiveMatches()
                                                          ▼
   SingleFlightCache<LiveMatch[]>  ◄── set / revalidate ── listBreaker (4 failures -> open 15 s)
   (fresh 1800 ms · stale 6 h · max 8 entries)
        │  every changed signature -> upsert live_matches (payload)
        ▼
   GET /api/live/matches  ──► {matches, meta: {cache, stale, stats, byGroup, ...}}
   app/page.tsx (SSR)     ──► getLiveMatchesForPage()

getLiveMatchDetail(id)  ──► SingleFlightCache<LiveMatchDetail> (64 entries, same fresh/stale, detailBreaker)
        │  miss: fetchCricbuzzMatch(sourceId) = scores page + scorecard page in parallel
        │        parseMatchCentre() + parseScorecard() + mergeScorecard()
        │        -> upsert live_matches.detail snapshot
        ▼
   GET /api/live/matches/:id  ──► {match, meta}
   app/match/[id]/page.tsx (SSR) ──► getLiveMatchDetailForPage(id)
```

**Cache semantics** (`SingleFlightCache`):

- `get(key, fetcher)`: fresh entry returned directly; stale entry returned **immediately** while a single background refresh runs (stale-while-revalidate); concurrent misses coalesce into one upstream call; last good value is served on error; breaker opens after 4 consecutive failures for 15 s and falls back to stale/snapshot data.
- `meta.cache` is one of `fresh`, `stale`, `snapshot`, `miss` so the UI can show "cached score - refreshing in the background" / "showing the last saved snapshot".
- `fetchText` uses a shared browser-like User-Agent, `accept-language: en-IN`, `AbortController` timeout (`UPSTREAM_TIMEOUT_MS`, default 8000 ms) and `cache: 'no-store'`.

**Parsing contract** (covered by `tests/cricbuzz.test.ts`, 19 tests):

- Cricbuzz embeds Next.js "flight" rows; `decodeFlight(html)` finds the flight payload, `extractFlightJson` walks balanced JSON objects for keys like `matchHeader`, `miniscore`, `matchScoreDetails`, `commentaryPageData`, `scoreCard`.
- List rows are normalised to `LiveMatch`: `{id: 'cb-<id>', sourceId, seriesName, matchDesc, state, stateGroup: 'live'|'break'|'upcoming'|'completed', startDate, status, teams: {team1, team2}, scores[], venue, ...}`, sorted live -> break -> upcoming -> completed.
- Detail adds `header` (`status`, `result`, `venue`, `toss`, `matchFormat`), `miniscore` (striker/non-striker/bowler, partnership, lastWicket, recentOvsStats, target, runsNeeded, ballsRemaining, CRR/RRR, maxOvers) and `commentary[]` (`commentary`, `over-separator`, `other`; `ballMetric`, `overSummary`, `isWicket`, `isBoundary`).
- **First-innings safety:** Cricbuzz sends `target: null` and `remRunsToWin: 0` in the first innings; the parser only derives a target from an explicit positive `target` or a positive remainder in innings 2+, so the UI never shows a fictional chase equation in the first innings (regression test exists).
- `maxOvers` is format-aware (T20 20, ODI 50, otherwise null); scorecard rows are sorted in batting/bowling order and striker flags are preserved; `yetToBat` lists batters without a dismissal description who have not batted.

**Outage behaviour:** if upstream fails, the poller keeps the last good list (stale), then the DB snapshot (`snapshot`), then an empty list with `meta.cache='miss'`. The portal shows an empty/notice state rather than crashing. `LIVE_DISABLED=true` turns polling and upstream calls off (tests).

### 7.2 News desk (`server/services/newsService.ts`, `server/llm/news.ts`, parsers in `cricbuzz.ts`)

```
startNewsPoller() ── every NEWS_POLL_MS (10 min) ──► fetchCricbuzzNews() (several Cricbuzz news pages)
                                                     fetchEspnNews() (ESPNcricinfo RSS)
                                                     -> parse -> upsertNewsItems() (pending)
                                                     -> analysePendingNews(): up to NEWS_AI_PER_CYCLE (6)
                                                          provider.analyzeNews({title, excerpt, context, storyType, source})
                                                          -> validateNewsAnalysis()  (grounded summary <= 200 chars,
                                                                                       valid category, 1-5 tags present in text)
                                                          -> fallbackNewsAnalysis() on null/invalid
                                                          -> UPDATE news_articles SET summary, category, tags, ai_status
   GET /api/news?category=&limit=&source=   -> listNews() reading Postgres (newest first)
   GET /api/news/categories                 -> per-category counts + total
   GET /api/metrics                         -> news metrics (AI/fallback/pending counts, last ingest time)
```

- **Categories (fixed):** International, IPL, T20 Leagues, Women, Domestic, Analysis, Other.
- **Fallback categorisation** uses explicit keyword rules (women/WPL -> Women; IPL -> IPL; BBL/PSL/SA20/... -> T20 Leagues; Ranji/County/... -> Domestic; international teams/tournaments -> International; opinion/feature/preview -> Analysis; else Other).
- **Fallback summary** is a trimmed excerpt-based sentence; AI summaries must be grounded in the scraped text (numbers checked) and pass length/category/tag validation, otherwise the fallback is stored.
- **Cold start:** the first poller cycle ingests immediately at boot; observed local snapshots: 15-33 new/seen items (Cricbuzz + ESPNcricinfo fallback), 18 articles total, categories International 11, IPL 1, T20 Leagues 1, Women 2 (with AI paused -> all `fallback`; AI enabled classifies pending rows on the next cycle).
- **Security:** news URLs are stored/rendered as external links only; images go through `NewsImage` with offline placeholder fallback; no article HTML is injected into the page (titles/summaries are plain text).

---

## 8. AI layer & grounding guardrails

### Provider abstraction

`server/llm/types.ts` defines `LlmProvider`; `server/llm/provider.ts` selects it from env:

- `LLM_MODE=plan2api` (or unset with a `PLAN2API_KEY` present) -> `Plan2ApiProvider`.
- `LLM_MODE=mock`, or no key -> `MockProvider` (deterministic templates; no network).
- **Current runtime:** `LLM_MODE=mock` (AI paused by operator on 26 Dec). Provider selection is lazy and cached per process; changing `.env` requires a restart.

### Plan2API provider (`server/llm/plan2api.ts`)

- OpenAI-compatible chat completions via the official `openai` SDK: `POST {PLAN2API_BASE_URL}/chat/completions`, default base `https://api.plan2api.com/v1`, model `gemini/gemini-4-hydrogen-xhigh`.
- **`reasoning_effort`** defaults to `low` (`PLAN2API_REASONING_EFFORT`; set empty/`off`/`default` to omit). Measured: ~42 s / ~9,500 reasoning tokens at gateway default vs ~3 s / ~220 tokens at `low`.
- **Concurrency limiter:** `PLAN2API_MAX_CONCURRENCY` default 3 (gateway free plan allows 4; one slot kept for probes/other callers). Waiters queue with a deadline shared with the call itself - queue wait + network time is bounded by the per-feature timeout.
- **JSON mode:** sends `response_format: {type:'json_object'}`; if the gateway rejects it with a 400 mentioning response_format/json_object, retries once without it. Output fences are stripped before `JSON.parse`. `maxRetries: 0`; any failure logs and returns `null`.
- **Per-feature calls and deadlines:**

| Method | Used by | Output JSON | Timeout | Max tokens | Temp |
|---|---|---|---|---|---|
| `generateCommentary({ball})` | Commentary queue | `{line}` (<= 120 chars) | 10 s | 120 | 0.7 |
| `generateSummary({facts})` | Summary job (G2) | `{summary, highlights[3]}` | 15 s | 400 | 0.4 |
| `moderateMessage({text})` | Chat moderation layer 2 | `{blocked, category}` | 7 s | 60 | 0 |
| `classifyAsk({question, intents})` | Ask router fallback | `{intent, answerable, batter?, bowler?, over?, innings?}` | 8 s | 120 | 0 |
| `analyzeNews(input)` | News desk | `{summary, category, tags}` | 9 s | 220 | 0.2 |

### Grounding guardrails - the core safety property

Every AI-originated string passes a validator before it is shown or stored (`server/llm/validators.ts`, `server/llm/news.ts`):

1. Non-empty string within the length cap.
2. No URLs, `www.`, HTML-like tags or code fences; newlines rejected unless explicitly allowed (Ask allows them).
3. **Numeric grounding:** every numeric token in the output must exist in the allowed-number set derived from the source facts. One invented score, milestone, run rate or stat rejects the whole output.
4. Feature-specific structure checks: summary needs exactly 3 highlights; news needs a valid category and tags that appear in the source text; Ask must map to a whitelisted intent.

| Feature | Allowed numbers come from | On rejection / failure |
|---|---|---|
| Ball commentary | That ball's wire payload | Deterministic `fallbackCommentary(ball)` |
| Innings summary | The innings `facts` object | Deterministic `fallbackSummary(facts)` |
| Ask answer | Stored facts + derived values (overs string, run rate, balls left, runs needed, required rate, window display over) | Canonical refusal |
| News summary/category/tags | Scraped title/excerpt/context | `fallbackNewsAnalysis(input)` (keyword category + excerpt summary + derived tags) |

### Commentary pipeline (never blocks the feed)

- After commit + broadcast, `enqueueCommentary` pushes a job into an in-process queue (max concurrency 2, depth 20, max age 8 s).
- If the queue is backlogged or the oldest job waited > 8 s, the template is persisted immediately and no LLM call is made.
- On completion the line is validated, written to `balls.commentary` / `commentary_source`, and published as a `commentary` event keyed by `seq`; clients patch the ball in place.

### Summary pipeline (G2)

- The innings-ending transaction inserts a `pending` `innings_summaries` row with `InningsFacts` (teams, runs, wickets, overs, run rate, target, top batter/bowler, boundaries, extras, dots, result).
- After commit, `processSummaryJob` calls the provider -> validates summary + exactly 3 highlights -> else grounded template -> `ready` + publishes `innings_summary`. Errors mark the row `failed`.
- UI: "Innings summaries" section in the demo Match Centre + `GET /api/matches/:id/summaries`.

### Ask the match pipeline

1. Load facts (current state, last 4 summaries, top 5 leaderboard, last 8 balls). Unknown match -> 404.
2. Deterministic fast path: explicit unsupported topics -> canonical refusal; otherwise keyword patterns + known player names -> whitelisted intent.
3. If no deterministic route and an AI provider is active: `classifyAsk` may map to a whitelisted intent (`unsupported` / `answerable:false` / unknown -> refusal).
4. `render(route, facts)` composes the answer from stored facts only.
5. Numeric grounding gate; failure -> canonical refusal: _"I can only answer from the stored data for this match - the live score, player stats, overs, predictions and results. I can't answer that."_

Because the model never writes Ask answers, a wrong classification yields a grounded-but-imprecise fact or a refusal - never a fabricated stat.

---

## 9. Chat, rate limiting & moderation

`POST /api/matches/:id/chat` (Bearer):

1. **Validate & normalise** (`chatService.ts`): trim, collapse whitespace; empty or > 300 chars -> `400`.
2. **Rate limit first** (`rateLimit.ts`): key `krikbuzz:rl:chat:<matchId>:<userId>`, sliding 10 s window, **5 accepted attempts per fan per match**. Atomic Redis Lua over a sorted set; throttled -> `429 RATE_LIMITED` with `Retry-After` + `retryAfterSeconds`. Every attempt reaching the check counts (prevents blocked-message floods becoming free LLM abuse). In-process fallback when Redis is unavailable.
3. **Moderation** (`moderation.ts`):
   - Layer 1 (always, synchronous): normalised blocklist rules for threat, sexual, hate, abuse, spam (links, phone numbers, emails, DM/buy-now). Folds leetspeak and collapses single-character obfuscation; ordinary cricket banter passes.
   - Layer 2 (optional, only when an AI provider is active): ambiguous messages -> `moderateMessage` (7 s timeout). Model failure means "not blocked by AI"; layer 1 stays authoritative.
   - A block writes a `moderation_events` audit row (no message text) and returns `422 MESSAGE_BLOCKED`.
4. **Persist & broadcast:** insert into `chat_messages`, publish `chat`, respond `201 {message}`.

---

## 10. Simulator loop & single-leader election

`server/services/simulatorLoop.ts` keeps match `demo` alive forever, also with multiple workers:

- **Leader lease (Redis):** `krikbuzz:sim:leader` holds a random loop id with 3 s TTL, renewed every 1 s by a Lua script (renew if owner, else atomic `SET NX PX`). Only the lease holder ticks. Workers wait up to 1.5 s for Redis at boot; if Redis is reconnecting they keep their last known leadership state (using the `FOR UPDATE` + `UNIQUE(seq)` safety net).
- **No Redis:** only cluster worker 0 runs the loop (`KB_WORKER_INDEX`), or the sole process in single mode.
- **Cadence:** target `SIM_TARGET_MS`, default **45,000 ms** (calm product pace - 6-ball over takes ~4.5 minutes), clamped to [500, 60,000] ms. The timer is compensated for tick work time and ticks never overlap.
  - **Contract note:** the brief asks for at least one ball every <= 3 s. Set `SIM_TARGET_MS=2000` to restore that cadence (single env knob, no code change); tests run with `SIM_TARGET_MS=2000`. `GET /api/health` reports `simTargetMs`; `verify:live` and `loadtest` detect slow cadence and drive real balls through the admin-only `POST /api/matches/demo/simulate` endpoint so realtime checks stay fast.
- **Boot/stall catch-up:** if the newest ball is older than the target at startup or after an error stall, a ball is bowled immediately.
- **Errors** back off 1 s and retry; the loop never terminates.

---

## 11. Frontend architecture (light editorial design)

### Theme

- Tailwind v4 CSS-first theme in `app/globals.css`: `--color-ink #0f172a`, `--color-paper #f6f7f9`, `--color-line #e2e8f0`, `--color-brand #d81f26`, `--color-brand-dark #b3141b`, `--color-brand-soft #fef2f2` -> utilities `text-ink`, `bg-paper`, `border-line`, `bg-brand`, `bg-brand-dark`, `bg-brand-soft`.
- Cards: `rounded-lg border border-line bg-white shadow-sm`; primary buttons `bg-brand text-white hover:bg-brand-dark`; no gradients, glows or dark glass. Custom keyframes kept: `kb-ball-in`, `kb-toast-in`, `kb-pulse`, `kb-scroll`; `prefers-reduced-motion` respected.
- `app/layout.tsx`: light metadata (`Krikbuzz — Live Cricket Scores, News & Match Centre`), white theme color, `colorScheme: 'light'`, PWA provider + service worker registration.
- `app/icon.svg` + `public/icons/*`: red rounded-square K mark on white.

### Routes

| Route | Rendering | Data | Interactivity |
|---|---|---|---|
| `/` | Server component, `force-dynamic`, Node runtime | `getLiveMatchesForPage()`, `listNews({limit:18})`, `listNewsCategories()`, demo `MatchSummary` - all in parallel with per-source try/catch | `HomeLiveScores` (tabs, 8 s poll), `HomeNews` (category tabs via API, 5 min poll), `DemoMatchCard` (7 s poll) |
| `/match/demo` | Server component, `force-dynamic` | Postgres snapshot via `listMatchSummaries`, `getMatchDetail`, `getRecentChat` | Full WS Match Centre (`MatchCentre` + hooks + panels) |
| `/match/[id]` | Server component, `force-dynamic`; `demo` -> redirect `/match/demo` | `getLiveMatchDetailForPage(id)` (cache/snapshot) | `RealMatchClient` (10 s poll, scorecard/commentary tabs, refresh, cached notices) |

### Portal home layout

- Sticky white `SiteHeader` (brand mark, Live Scores / News / Match Centre links, primary CTA).
- Slim "Live desk" masthead strip with counts (matches in play, stories on the desk) and anchor links.
- Two-column grid on `lg` (`minmax(0,1fr) 340px`): main column has `HomeLiveScores` (`#live-scores`) then `HomeNews` (`#news`); sidebar has `DemoMatchCard` + "Inside the Match Centre" feature list. Mobile stacks in the same order.
- `HomeLiveScores`: state tabs All / Live / Upcoming / Completed, rows show team tones, per-innings scores, status/result line, venue/start time (IST via `formatStartIst`), live pulse pill; every row links to `/match/{id}`.
- `HomeNews`: lead story (large image, category badge, 2-line summary, relative time) + list of stories with thumbnail fallback, category chips, "updated X ago" and "AI/fallback" source footnote; refreshes from `/api/news?category=...` + `/api/news/categories`.
- Server passes `fetchedAtIso` into `HomeNews` so relative "updated" text is deterministic on first paint (no hydration mismatch); `TimeAgo` renders client-only.

### Match Centre (demo) panels

`MatchCentre` orchestrates `useMatchStream` + auth + toasts; panels: `Header` (connection pill, viewers, RTT, push bell, install button, admin Simulate, sign in/out), `Scoreboard`, `BallFeed` (newest first, highlight styles for fours/sixes/wickets, empty-state copy mentioning ~45 s cadence), `Summaries`, `PredictionPanel` (three buckets with `bucketMeta` idle/selected styles, countdown/lock state, points), `Leaderboard`, `ChatPanel` (moderation/rate-limit/offline states), `AskPanel` (grounded question buttons, free-text input, mic, read-aloud), `AuthModal`, `OfflineBanner`, plus `BootError` / offline snapshot boot states.

### Accessibility & QA hooks

All interactive controls keep visible focus rings, `aria-label`s and stable ids (`#predict`, `#chat-input`, `#ask-input`, `#auth-email`, `#auth-password`; landmarks "Live scoreboard", "Live ball-by-ball feed", "Innings summaries", "Predict the next over", "Fan leaderboard", "Live fan chat", "Ask the match"; buttons "Install Krikbuzz as an app", "Enable wicket alerts", "Refresh live scores", "Refresh news", "News categories", "Filter matches", etc.). Browser QA checks zero horizontal overflow at 390x844 and 1440x900.

---

## 12. Bonus features

### 12.1 PWA & offline scorecard

- `app/manifest.ts` -> `/manifest.webmanifest` (name, short_name, standalone, white theme, icons 192/512/maskable). `PwaProvider` registers `/sw.js` and exposes install prompt state; header shows an install button when available.
- `public/sw.js` (`krikbuzz-v2`):
  - Navigations: network-first, cache the last successful HTML per URL in `krikbuzz-v2-pages`, fall back to cached page then `/` then a light offline HTML page.
  - Static assets (`/_next/static/`, `/icons/`, manifest, icon): cache-first + background refresh.
  - `/api/*` and `/ws` are never cached. `/sw.js` served no-store by Caddy.
  - `push` + `notificationclick` handlers (focus/open payload URL).
- `lib/offline.ts` + `useMatchStream`: debounced mirror of `{match, balls, chat, summaries}` to `localStorage` (`krikbuzz.snapshot.v1.<matchId>`), plus a cached leaderboard. When `navigator.onLine === false` at load, the snapshot is restored, `OfflineBanner` explains the saved state, and writing actions (Ask, predict, chat) are disabled/read-only. Back online -> WS reconnect with `since=lastSeq` and REST resync.
- QA (headless): SW ready + controlling, cache contents verified, offline reload renders scorecard + banner, offline notes in chat/prediction/leaderboard, back-online returns to live.

### 12.2 Wicket push notifications

- `web-push` + VAPID keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`; generate with `npx web-push generate-vapid-keys`). Disabled gracefully when keys are absent (`/api/push/public-key` -> `{enabled:false}`).
- Routes: `GET /api/push/public-key`, `POST /api/push/subscribe` (Bearer, stores `{endpoint, p256dh, auth}` per user), `POST /api/push/unsubscribe`.
- `pushService.ts`: on each wicket ball, sends `{title, body, url, tag, seq, matchId}` to subscribers of that match; removes expired endpoints (404/410) from the table. Unit-tested in `tests/push.test.ts` (7 tests).
- Client: `usePushNotifications` handles permission + `pushManager.subscribe` + POST; header bell states ("Enable wicket alerts" / "Wicket alerts on — click to turn off"); signed-out click opens the auth modal first; unsupported/private-window errors surface as friendly toasts.

### 12.3 Voice Ask

- `AskPanel` integrates the Web Speech API: mic button toggles `SpeechRecognition` (interim results fill the input, final result submits the question), per-answer "Read this answer aloud" and a global "Read answers aloud" toggle backed by `speechSynthesis` (cancelled on unmount / new answer).
- Missing browser support or denied mic permission shows an inline `role="alert"` message; controls are disabled offline with explanatory copy.

---

## 13. Multi-instance scaling (G1), deployment & security

### 13.1 Two-instance cluster

- `WEB_CONCURRENCY=2`: cluster primary sets `cluster.schedulingPolicy = SCHED_RR` and forks two workers; each has Next.js + WS hub + simulator loop (lease-elected).
- **Event bus:** `RedisBus` publishes each event once to `krikbuzz:events`; every worker fans it out locally; publisher dispatches locally first. `LocalBus` when Redis is not configured.
- **Single simulator writer:** Redis lease + `FOR UPDATE` + `UNIQUE(seq)`.
- **Shared rate limit:** chat, ask, login, and signup sliding-window counters share Redis Lua scripts (`server/services/rateLimit.ts`).
- **Single-poller live/news runtime:** `isFeedPollerWorker()` gates `startLivePoller()` and `startNewsPoller()` to worker `#0` (or single-process mode). Worker `#0` writes normalised live scores into **Redis L2** (`krikbuzz:live:list:v1`), diffs match signatures before writing Postgres (`PERSIST_CONCURRENCY=4`), and publishes `live_update` events to power **`GET /api/live/stream` (SSE)** across every worker. Non-leader workers read Redis L2 before touching upstream. News claims pending rows atomically via **`FOR UPDATE SKIP LOCKED`** (`processing` state + 2-minute crash recovery) with cross-source title dedupe.
- Verified earlier on 2 workers: 12 WS clients split 6/6, all received the same 4 balls; latest hardened single-instance 2 s cadence numbers are in `docs/TEST_RESULTS.md` (`verify:live` 44/44, `loadtest` 50/50, 350 deliveries, p95 33 ms).

### 13.2 Production deployment artifacts

| File | Role |
|---|---|
| `Dockerfile` | Multi-stage Node 22 image: `npm ci` -> `npm run build` -> prune dev -> `--chown=nextjs:nodejs` copies -> non-root `nextjs` user -> runs `dist-server/server.mjs`; healthcheck hits `/api/health` |
| `deploy/docker-compose.prod.yml` | Caddy (80/443, automatic HTTPS) + app (built image, `WEB_CONCURRENCY=2`, private Redis) ; Postgres external (Supabase pooled URL). Run from `deploy/` so `DOMAIN`/`ACME_EMAIL` interpolate |
| `deploy/Caddyfile` | `handle @sse` (`flush_interval -1` for `/api/live/stream`) + fallback `handle` `reverse_proxy app:3000` (WS upgrade forwarded), HSTS + security headers, `/sw.js` no-store |
| `deploy/env.production.example` | Production env template with placeholders (`SIM_TARGET_MS=2000`, JWT_SECRET, admin creds, Supabase URL, Plan2API key, VAPID keys, optional rate/WS/SSL/retry knobs) |
| `deploy/oracle-setup.md` | Step-by-step Oracle Cloud Always Free ARM VM + Supabase + DNS + compose runbook |
| `.github/workflows/ci.yml` | CI on push/PR: Postgres 16 service on 5433, `npm ci`, typecheck, `npm test` (mock LLM), `npm run build` |

### 13.3 Security model

| Concern | Control |
|---|---|
| Password storage | `bcryptjs` cost 10; never returned or logged |
| Sessions | JWT HS256 (`jose`), 7-day expiry, secret >= 32 chars from `JWT_SECRET` |
| Role enforcement | `withAuth` / `withAdmin` wrappers; fan tokens get `403 FORBIDDEN` on `simulate`; signup always creates `fan` |
| Input validation | Zod schemas + manual checks for `since`/`limit`; bounded lengths (chat <= 300, question <= 300, WS payload capped) |
| SQL injection | Parameterised queries everywhere |
| Abuse / spam | Redis sliding-window rate limits on chat (`5/10 s`), ask (`12/min`), login (`10/min` per IP+email), and signup (`5/10 min` per IP) returning `429 RATE_LIMITED` + `Retry-After`; hardened blocklist (NFKC, zero-width stripping, spaced-letter collapse) + optional AI moderation |
| Push SSRF | `validatePushEndpoint` requires HTTPS, blocks localhost/private/link-local/IP literals, and allowlists standard Web Push service hostnames; wicket alerts deep-link to `/match/<matchId>` |
| DB TLS & retention | Postgres verifies TLS certificates by default (`DATABASE_SSL_INSECURE=true` opt-out only); `runGlobalRetention()` prunes old `news_articles`, stale completed `live_matches`, and `moderation_events` |
| WS abuse | `since` validation, 30 s `matchExists` cache, production `Origin` check (`PUBLIC_URL`, same-host, `WS_ALLOW_ORIGINS`, empty allowed for CLI/tests), per-IP concurrent cap (`WS_MAX_CONNECTIONS_PER_IP`, default 200), 1 MB buffered cap -> `1013`, 30 s heartbeat, malformed frames ignored |
| Upstream scraping | User-Agent + timeouts + circuit breaker; scraped text/HTML never injected as HTML; news links open externally with `rel="noopener noreferrer"`; images rendered via `<img>` with fixed alt/fallback |
| Secrets | `.env` git-ignored; only `.env.example` and `deploy/env.production.example` (placeholders) tracked; API keys and VAPID private key are server-side only |
| PII in moderation | Blocked text is not stored; only category/source audit metadata |
| Headers / transport | Caddy: HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`; HTTPS + WSS same origin |

Known gaps for a public launch: no CDN/edge-level rate limiting, no refresh-token rotation or server-side JWT revocation (`localStorage` tokens), no CAPTCHA/bot protection on auth.

---

### 14.3 Visual UML Architecture Diagrams

```mermaid
flowchart LR
    Client["Client PWA<br/>(WS + SSE + Offline)"] --> Edge["Edge Proxy<br/>(Render / Caddy HTTPS)"]
    Edge --> Web["Next.js 16 + Custom WS Server<br/>(SSR, REST, /ws, /api/live/stream, /admin)"]
    Web --> Bus["EventBus<br/>(LocalBus / RedisBus)"]
    Web --> Cache["SingleFlightCache<br/>(SWR + CircuitBreaker)"]
    Web --> PG[("Postgres (Supabase)<br/>12 Tables")]
    Bus -. "cluster" .-> Redis[("Redis<br/>Pub/Sub, L2, Lease, RL")]
    Cache --> Cricbuzz["Cricbuzz / ESPN RSS"]
    Web --> AI["Plan2API LLM<br/>(Ground-Validated)"]
    Web --> Push["Web Push (VAPID)"]
```

```mermaid
sequenceDiagram
    participant C as Fan Client
    participant W as WS Hub (/ws)
    participant DB as Postgres
    C->>W: Connect ?matchId=demo&since=lastSeq
    W->>W: Join room & buffer live events
    W->>DB: SELECT balls WHERE seq > lastSeq ORDER BY seq
    W-->>C: hello + replayed balls (ascending)
    W-->>C: Flush buffered live events (seq > lastReplayed)
    Note over C,W: Exactly-once transition from replay to live
```

```mermaid
stateDiagram-v2
    [*] --> Open: Over not started
    Open --> Locked: 1st delivery bowled
    Open --> Submitted: POST /predictions (FOR SHARE + UNIQUE)
    Submitted --> Scored: Over ends (10 / 3 / 0 pts)
    Submitted --> Void: Innings ends early
```

---

## 14. Trade-offs, failure modes & roadmap

### 14.1 Key decisions

| Decision | Alternative considered | Why this choice |
|---|---|---|
| Custom Node server + raw `ws` on the same port as Next | Hosted realtime (Pusher/Ably/Socket.IO); serverless | The brief requires a raw WS endpoint at `/ws` plus an always-on simulator, which serverless cannot provide. One process is same-origin, no CORS/mixed content, deployable on any VPS |
| PostgreSQL for the demo hot path (state + feed + leaderboard + chat + summaries) | Redis Streams / MongoDB / separate TS store | Atomic ball + prediction scoring + leaderboard updates with simple constraints; the hot path is tiny |
| Cricbuzz flight-JSON scraping through a single-flight cache rather than a paid API | Official API feeds, third-party aggregators | No API keys or cost; cache + stale-while-revalidate + snapshot means upstream slowness never reaches the UI; parsers are fixture-tested. Trade-off: markup changes can break parsing until fixtures are refreshed |
| News served from Postgres after background analysis | Analyse on request | Fast page/API response even when the LLM is slow; failures simply store fallback analysis and the feed stays populated |
| Suspending AI to `LLM_MODE=mock` | Removing AI code | Paused per operator request (key hygiene/cost); identical API contracts and grounded fallbacks keep every feature working, and re-enabling is one env change |
| Plan2API `reasoning_effort=low` + concurrency 3 + JSON mode | Gateway default effort; unlimited concurrency | Low keeps calls in the 3-8 s budget (vs ~42 s at default); concurrency 3 avoids the gateway's 4-request 429 limit; JSON mode gives deterministic parsing with a fallback retry |
| Grounding by numeric whitelist + template fallbacks | Trust the prompt; human review | Cheap, testable, blocks invented stats; the demo never depends on AI availability |
| 45 s/ball demo cadence by default | Strict 2 s ticker | Calm, readable product pace (over prediction is playable); `SIM_TARGET_MS=2000` restores the contract cadence; the health endpoint advertises the value so tooling adapts |
| Light editorial redesign with Tailwind utilities only | Keep dark glass theme | Matches a real cricket portal (Cricbuzz-style), better readability/contrast for long tables and news, less "AI slop" |
| Raw `<img>` for news thumbnails | `next/image` remote loader | Unknown external hosts (Cricbuzz/ESPN CDNs) - plain `<img>` with `loading="lazy"`, `referrerPolicy="no-referrer"` avoids allow-listing every CDN and keeps builds offline-safe |
| Polling real match detail every 10 s | Push real matches over `/ws` now | Ships the real portal faster; WS fanning out real matches needs an upstream diffing layer and is the next product step (see 14.3) |

### 14.2 Failure modes & resilience

| Failure | Effect | Recovery |
|---|---|---|
| Postgres briefly unavailable at boot | Server retries schema/seed 20x at 1 s intervals | Boot succeeds once Postgres is up; otherwise exits non-zero |
| Redis not configured | `LocalBus`, in-process chat rate limits, single/worker-0 simulator | Full functionality inside one process (tests/dev) |
| Redis configured but unreachable | Workers keep serving; chat limiter falls back to memory; simulator waits for lease (unless already held) | Resumes when Redis returns; clients replay via `since` |
| Worker crash | Cluster primary respawns it after 500 ms | Clients reconnect with `since` and replay the gap |
| Slow/stalled WS client | Buffered amount > 1 MB -> close `1013` | Client reconnects with `since=<lastSeq>` |
| Plan2API timeout/error/bad JSON/ungrounded | Caller gets `null` | Deterministic grounded templates / layer-1 moderation / canonical refusal / fallback news analysis |
| Cricbuzz list or detail fetch fails | Single-flight cache serves stale; circuit breaker opens 15 s; last DB snapshot as last resort | Next successful poll refreshes; UI shows cached-snapshot notice, never a 500 |
| Cricbuzz markup change | Parser may return partial/empty detail for a match | Fixture tests catch known shapes; `scripts/probe-feeds.ts` speeds diagnosis; list still works from other parsed fields; roadmap: canary + parser alerts |
| ESPN RSS missing | News still ingested from Cricbuzz pages | Other source keeps working |
| Push keys missing | `/api/push/public-key` reports disabled, bell shows a friendly message | Add VAPID keys |
| Service worker unavailable (private mode) | App works online; push subscription fails gracefully | Message suggests a normal window |
| Summary job crash after commit | `innings_summaries` row stays `pending` | Facts snapshot stored in row for retry |

### 14.3 Planning / roadmap

**Phase 0 - before submission (operator actions):** rotate the Plan2API key (it was exposed during setup); re-enable AI (`LLM_MODE=plan2api` + restart) and confirm `ai_status='ai'` news + live commentary/summary/ask; deploy to Oracle Always Free + Supabase + domain per `deploy/oracle-setup.md`; run `BASE_URL=https://<domain> npm run verify:live` + `loadtest` + PWA/push/voice checks over HTTPS; choose the final cadence (`SIM_TARGET_MS=45000` calm vs `2000` strict <= 3 s); fill the live link; final secret scan + push.

**Phase 1 - next product iteration:**

1. **Interactive real matches:** extend the match adapter so real Cricbuzz fixtures support predictions, leaderboard, chat, and grounded Ask (poller-driven ball diffing instead of simulator).
2. **Server-pushed real scores:** publish Cricbuzz list/detail diffs over `/ws` rooms (`live:<id>`), keep polling as fallback; real match pages and home append new balls/score changes without reload.
3. **News desk upgrades:** cross-source dedupe (canonical URLs + title similarity), full article pages, live "new story" badge, backlog re-analysis, tag/team pages, more feeds, AI extraction of key facts.
4. **AI cost & latency controls:** Redis-backed response cache, Ask per-user rate limit, per-feature daily budgets, fallback provider chain, versioned prompts.
5. **Match centre breadth:** series pages, player pages, points tables, recent-overs strip on real matches.

**Phase 2 - scale & hardening:**

1. **Realtime tier:** dedicated WS gateway with Redis Streams / NATS, per-match channels, graceful connection draining on deploy; target 100k concurrent fans per live match.
2. **Data tier:** PgBouncer / read replicas, Redis cache shared across workers for live list/detail, CDN in front of static and ISR pages, archived completed matches.
3. **Observability & QA:** structured logs, Prometheus metrics (expand `/api/metrics`), uptime checks, Sentry, Playwright E2E in CI, recorded Cricbuzz fixture canary.
4. **Trust & safety:** report/block users, admin moderation console, abuse analytics.

**Out of scope:** betting/odds, fantasy, payments, multi-language UI, native mobile apps, user-uploaded media.
