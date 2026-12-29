# Krikbuzz

**A live cricket portal with real Cricbuzz scores, a real Cricbuzz + ESPNcricinfo news desk, and an interactive Match Centre powered by WebSockets, transactional predictions, and parallel tool-calling grounded AI.**

Built for **AccioJob India AI Open - Full Stack Developer (Build)**.

- **Live link:** https://krikbuzz-aqtn.onrender.com (Render Docker + Supabase Postgres, `SIM_TARGET_MS=2000`, push enabled, SSE streaming)
- **GitHub repo:** https://github.com/Pranav1632/krikbuzz
- **Architecture deep dive:** [`ARCHITECTURE.md`](./ARCHITECTURE.md)
- **Walkthrough / demo script:** [`docs/WALKTHROUGH.md`](./docs/WALKTHROUGH.md)
- **Test evidence:** [`docs/TEST_RESULTS.md`](./docs/TEST_RESULTS.md)
- **AI usage log:** [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md)

---

## 1. Product Surfaces

Krikbuzz combines **real live cricket data** and the **full Round 2 interactive Match Centre** in one backend:

| Surface | Route | What it does |
|---|---|---|
| **Cricket Portal Home** | `/` | Clean white, Cricbuzz-style editorial home: **real live scores from Cricbuzz** (All / Live / Upcoming / Completed tabs, **SSE live stream** with 8 s polling fallback), **real cricket news desk** (Cricbuzz + ESPNcricinfo RSS, cross-source deduplicated, categorised with tabs), and a live demo Match Centre sidebar card. |
| **Interactive Match Centre (Demo)** | `/match/demo` | Full realtime experience: raw WebSocket ball-by-ball feed with reconnect replay, **parallel tool-calling "Ask the match" at the top** (with player/team comparisons & voice input/read-aloud), **transactional over predictions** (`10 / 3 / 0` pts), live leaderboard, moderated fan chat (`5 / 10 s`), **two-stage commentary** (instant deterministic -> async AI upgrade), AI innings summaries with 3 highlights, admin simulation, PWA offline scorecard, and wicket push alerts. |
| **Real Match Centre** | `/match/cb-<id>` | Live Cricbuzz match detail: score header, mini-score (striker/non-striker, bowler, chase equation only when chasing, last 5 overs), full batting & bowling scorecards, and ball-by-ball commentary (refreshes every 10 s while visible). |
| **Operator Control Panel** | `/admin` | Env-protected demo toggle panel *(separate from the Round 2 Bearer JWT contract, `robots: noindex`)* to switch AI mode (`mock` <-> `plan2api`), change ball cadence (`2s` / `5s` / `15s` / `45s` / `60s` / custom ms), pause/resume simulator, trigger manual balls/news refresh, and inspect live diagnostics. |

---

### Status at a Glance

| Area | Status | Evidence / Notes |
|---|---|---|
| **Core contract (M1-M7, G1, G2)** | **Built + live verified** | **171 unit/integration tests** (9 files), **44/44** local contract checks at `SIM_TARGET_MS=2000`, **42/44** live on Render (see proxy close-code note in [`docs/TEST_RESULTS.md`](./docs/TEST_RESULTS.md)), **50/50** WS load test (0 dupes, 0 gaps). |
| **Real live scores (Cricbuzz)** | **Live on Render** | `34` real matches fetched from Cricbuzz flight JSON via worker-0 poller, `SingleFlightCache` (SWR), `CircuitBreaker`, Redis L2, diffed Postgres snapshots, **SSE `/api/live/stream`** + 8 s fallback, real match detail pages `/match/cb-<id>`. |
| **Real cricket news desk** | **Live on Render** | `36` real stories ingested from Cricbuzz (`18`) + ESPNcricinfo RSS (`18`), cross-source headline deduplication (`isDuplicateTitle`), **`FOR UPDATE SKIP LOCKED`** claim locking, AI or deterministic `Desk brief` classification. |
| **Predictions & leaderboard** | **Live on Render** | `0-5` / `6-10` / `11+` buckets, `FOR SHARE` vs `FOR UPDATE` locking, `UNIQUE` constraint, exact-once `10 / 3 / 0` scoring, early-innings `void`, `DENSE_RANK()` tie-breakers, live WS updates. |
| **Two-stage ball commentary** | **Built + tested** | Instant deterministic line persisted & broadcast immediately (0 ms AI wait), then upgraded live in place over WS when `plan2api` returns a valid numerically grounded rewrite. |
| **Parallel Tool-Calling Ask** | **Built + tested + top UI** | Fast deterministic multi-tool planner running up to **4 grounded tools concurrently (`Promise.all`)**, including **`compare_players`** & **`compare_teams`**, tool-trace badges, latency readout, canonical refusal, voice input/read-aloud. |
| **Bonus: PWA, Push, Voice** | **Live & tested** | Installable PWA, service worker (`public/sw.js`), offline scorecard restore, VAPID web push (**enabled on Render**, deep-links to `/match/<id>`, SSRF host allowlist), Web Speech voice Ask + read-aloud. |
| **Hardening & ops** | **Built + tested** | Sliding-window rate limits on chat (`5/10 s`), ask (`12/min`), login (`10/min`), signup (`5/10 min`); WS origin check, per-IP cap, 30 s `matchExists` cache; strict DB TLS verification by default; Unicode/obfuscation moderation; global retention pruning; 4-minute keep-alive ping (`keepAlive.ts`); `/admin` operator panel. |
| **Deployment** | **Live on Render + Supabase** | https://krikbuzz-aqtn.onrender.com (Docker, non-root `USER nextjs`, Singapore + Supabase `eu-west-1` pooler). Oracle Cloud + Caddy + Redis compose artifacts remain ready in `deploy/`. |

---

## 2. UML Architecture Diagrams

### 2.1 System & Deployment Component Diagram

```mermaid
flowchart TB
    subgraph Client["Client (Desktop / Mobile / Installed PWA)"]
        UI["Next.js React UI<br/>(/, /match/demo, /match/cb-id, /admin)"]
        SW["Service Worker (public/sw.js)<br/>App Shell Cache + Web Push Handler"]
        OFF["Offline Snapshot (localStorage)"]
        UI --- SW
        UI --- OFF
    end

    subgraph Edge["Edge / Proxy (Render HTTPS or Caddy)"]
        TLS["HTTPS / WSS Termination<br/>zstd/gzip + SSE flush_interval -1"]
    end

    subgraph App["Krikbuzz Node Server (Docker, non-root nextjs)"]
        NEXT["Next.js 16 App Router<br/>SSR Pages + REST API Route Handlers"]
        SSE["SSE Stream<br/>GET /api/live/stream"]
        WS["Raw WebSocket Hub<br/>/ws?matchId=...&since=..."]
        CTRL["Runtime Controls + /admin Auth<br/>(AI mode, cadence, pause/resume)"]
        SIM["Demo Simulator Loop<br/>(leader-safe, 500-60000 ms)"]
        POLL["Worker-0 Feed Pollers<br/>Live Scores (2.5 s) + News (10 min)"]
        ASK["Parallel Tool-Calling Ask Engine<br/>(Promise.all + Numeric Guardrail)"]
        COMM["Two-Stage Commentary Engine<br/>(Instant template -> AI upgrade)"]
        KA["Keep-Alive Ping (4 min)<br/>PUBLIC_URL/api/health"]
        CACHE["SingleFlightCache (L1)<br/>SWR + CircuitBreaker"]
        BUS["EventBus<br/>(RedisBus or LocalBus)"]

        NEXT --> ASK
        NEXT --> CTRL
        NEXT --> CACHE
        SSE --> BUS
        WS --> BUS
        SIM --> BUS
        SIM --> COMM
        COMM --> BUS
        POLL --> CACHE
        POLL --> BUS
    end

    subgraph Data["Data & State"]
        PG[("PostgreSQL (Supabase)<br/>12 Tables, Transactions & Snapshots")]
        RD[("Redis (optional cluster / G1)<br/>Pub/Sub, Leader Lease, L2 Cache, Rate Limits")]
    end

    subgraph Upstreams["External Upstreams"]
        CB["Cricbuzz Public Pages<br/>(Next.js flight JSON)"]
        ESPN["ESPNcricinfo RSS<br/>(Public XML Feed)"]
        LLM["Plan2API Gateway<br/>(OpenAI-compatible LLM)"]
        PUSH["Browser Push Services<br/>(FCM / Mozilla / Apple / Windows)"]
    end

    UI -- "HTTPS (SSR / REST)" --> TLS
    UI -- "EventSource (SSE)" --> TLS
    UI -- "WebSocket (WSS)" --> TLS
    TLS --> NEXT
    TLS --> SSE
    TLS --> WS
    KA -. "GET /api/health" .-> TLS

    NEXT --> PG
    WS --> PG
    SIM --> PG
    POLL --> PG
    COMM --> PG
    ASK --> PG

    BUS -. "optional" .-> RD
    SIM -. "leader lease" .-> RD
    CACHE -. "L2 list cache" .-> RD

    POLL --> CB
    POLL --> ESPN
    COMM -. "async when plan2api" .-> LLM
    ASK -. "fallback intent only" .-> LLM
    POLL -. "news batch AI" .-> LLM
    SIM -. "wicket push" .-> PUSH
    PUSH --> SW
```

---

### 2.2 Sequence Diagram — Ball Hot Path, Two-Stage Commentary & Reconnect Replay

```mermaid
sequenceDiagram
    participant Sim as Simulator / Admin
    participant PG as Postgres (match_state + balls)
    participant Bus as EventBus (Local / Redis)
    participant Hub as WS Hub (/ws)
    participant Fan as Fan Browser (useMatchStream)
    participant AI as Plan2API (Optional)

    Sim->>PG: BEGIN; SELECT match_state FOR UPDATE
    Sim->>PG: Apply cricket rules, INSERT ball (unique seq)
    Sim->>PG: Score pending predictions (10/3/0) + UPSERT leaderboard_totals
    Sim->>PG: UPDATE match_state (cycle, state, last_seq); COMMIT

    Sim->>Bus: publish {type: "ball", seq, score, ...}
    Sim->>Bus: publish {type: "prediction_window"} (+ result/leaderboard on over end)
    Bus->>Hub: Fan-out to match room
    Hub->>Fan: Deliver flat ball frame (low latency)

    par Stage 1: Instant Deterministic Commentary (0 ms AI wait)
        Sim->>PG: UPDATE balls SET commentary = template, source = "fallback"
        Sim->>Bus: publish {type: "commentary", seq, text, source: "fallback"}
        Bus->>Hub: Fan-out commentary immediately
        Hub->>Fan: Show line right away
    and Stage 2: Async AI Upgrade (only if LLM_MODE=plan2api)
        Sim->>AI: generateCommentary(ball) [hard timeout]
        AI-->>Sim: Candidate line
        Sim->>Sim: isGroundedText(line, allowedNumbers)
        Sim->>PG: UPDATE balls SET commentary = aiLine, source = "ai"
        Sim->>Bus: publish {type: "commentary", seq, text: aiLine, source: "ai"}
        Bus->>Hub: Broadcast upgrade
        Hub->>Fan: Replace line in place for same seq
    end

    Note over Fan,Hub: Network Drop & Reconnect Replay
    Fan->>Hub: WS /ws?matchId=demo&since=lastSeq
    Hub->>Hub: Join room synchronously (buffer live events)
    Hub->>PG: SELECT balls WHERE seq > lastSeq ORDER BY seq ASC
    Hub-->>Fan: Send {type: "hello", seq, since}
    Hub-->>Fan: Replay missed balls strictly ascending
    Hub-->>Fan: Flush buffered live events (drop seq <= lastReplayed)
    Hub->>Fan: Resume live stream (zero gaps, zero duplicates)
```

---

### 2.3 Sequence Diagram — Parallel Tool-Calling "Ask the Match"

```mermaid
sequenceDiagram
    participant User as Fan UI (AskPanel)
    participant API as POST /api/matches/:id/ask
    participant RL as Rate Limiter (12/min)
    participant Plan as planParallelTools()
    participant Tools as Tool Executor (Promise.all)
    participant PG as Postgres
    participant Guard as Numeric Grounding Gate
    participant LLM as Plan2API (fallback only)

    User->>API: { question: "Compare Arjun and Rohan and show last 3 balls" }
    API->>RL: checkAskRateLimit(clientIp)
    RL-->>API: allowed (or 429 + Retry-After)
    API->>PG: loadFacts(matchId) (state, summaries, leaderboard, recentBalls)
    API->>Plan: Match intents, players, overs, compare keywords
    Plan-->>API: [compare_players(a, b), recent_balls(3)]

    alt No deterministic tool matched
        API->>LLM: classifyAsk(question, ALLOWED_INTENTS)
        LLM-->>API: whitelisted intent (or unsupported)
    end

    par Execute up to 4 grounded read-only tools in parallel
        Tools->>PG: compare_players (batters/bowlers, SR, Econ)
        Tools->>PG: recent_balls / over_runs / last_wicket
    end
    Tools-->>API: Built outputs + per-tool ms traces

    API->>Guard: isGroundedText(combined, allowedNumbers)
    alt Valid & grounded
        Guard-->>API: Verified answer
        API-->>User: 200 { answer, tools, mode: "parallel"|"compare", latencyMs }
    else Unsupported or failed grounding
        Guard-->>API: CANONICAL_REFUSAL
        API-->>User: 200 { answer: CANONICAL_REFUSAL, mode: "refusal" }
    end
```

---

### 2.4 Entity-Relationship Diagram (PostgreSQL Schema)

```mermaid
erDiagram
    users ||--o{ predictions : submits
    users ||--o{ leaderboard_totals : ranks
    users ||--o{ chat_messages : posts
    users ||--o{ push_subscriptions : registers
    matches ||--|| match_state : holds
    matches ||--o{ balls : records
    matches ||--o{ predictions : tracks
    matches ||--o{ leaderboard_totals : aggregates
    matches ||--o{ chat_messages : contains
    matches ||--o{ innings_summaries : generates

    users {
        uuid id PK
        text email UK
        text password_hash
        text name
        text role "fan | admin"
        timestamptz created_at
    }
    matches {
        text id PK "e.g. demo"
        text name
        text team_a
        text team_b
        int overs_per_innings
    }
    match_state {
        text match_id PK,FK
        int cycle
        jsonb state_json "batters bowlers crease target"
        bigint last_seq
        timestamptz updated_at
    }
    balls {
        bigserial id PK
        text match_id FK
        bigint seq "unique match_id seq"
        int cycle
        int innings
        int over
        int runs
        boolean is_legal
        boolean is_wicket
        text commentary
        text commentary_source "ai or fallback"
    }
    predictions {
        bigserial id PK
        uuid user_id FK
        text match_id FK
        int cycle
        int innings
        int over "unique user match cycle inn over"
        text bucket "0-5 or 6-10 or 11+"
        text status "pending or scored or void"
        int points "10 or 3 or 0"
    }
    leaderboard_totals {
        text match_id PK,FK
        uuid user_id PK,FK
        int points
        int exact_hits
        int near_hits
        int scored_count
    }
    chat_messages {
        bigserial id PK
        text match_id FK
        uuid user_id FK
        text text
        timestamptz created_at
    }
    innings_summaries {
        bigserial id PK
        text match_id FK
        int cycle
        int innings "unique match cycle innings"
        jsonb facts
        text summary
        jsonb highlights
        text status
    }
    push_subscriptions {
        bigserial id PK
        uuid user_id FK
        text endpoint UK
        text p256dh
        text auth
    }
    moderation_events {
        bigserial id PK
        text match_id
        uuid user_id
        text source "blocklist | ai"
        text category
        timestamptz created_at
    }
    live_matches {
        text id PK "cb-<cricbuzzId>"
        text source
        text source_id
        text state
        jsonb payload
        jsonb detail
        bigint change_seq
        timestamptz updated_at
    }
    news_articles {
        text id PK
        text source "cricbuzz | espncricinfo"
        text url UK
        text title
        text summary
        text category
        jsonb tags
        text ai_status "pending | processing | ai | fallback"
        timestamptz published_at
    }
```

---

### 2.5 State Diagrams — Prediction Lifecycle & Upstream Circuit Breaker

```mermaid
stateDiagram-v2
    state "Prediction Lifecycle (per fan, per over)" as Pred {
        [*] --> WindowOpen: Over N not started (or mid-over N-1)
        WindowOpen --> Submitted: POST /predictions (FOR SHARE + UNIQUE)
        WindowOpen --> Locked: First delivery of over N bowled
        Submitted --> Scored: Over N ends (10 exact / 3 adjacent / 0 other)
        Submitted --> Voided: Innings ends before over N bowled
        Locked --> [*]
        Scored --> [*]
        Voided --> [*]
    }

    state "Upstream Circuit Breaker (Cricbuzz)" as CB {
        [*] --> Closed
        Closed --> Closed: Request succeeds (failures = 0)
        Closed --> Open: 4 consecutive failures
        Open --> HalfOpen: Cooldown elapsed (15 s)
        HalfOpen --> Closed: Single trial probe succeeds
        HalfOpen --> Open: Single trial probe fails
    }
```

---

## 3. Deep Dive — How Each Core System Works

### 3.1 Real Live Matches on `/` and `/match/cb-<id>`
**Pipeline:** `Cricbuzz HTML (flight JSON)` -> `Worker-0 Poller (2.5 s)` -> `SingleFlightCache + CircuitBreaker` -> `Redis L2 + diffed Postgres` -> `SSE (/api/live/stream)` -> `UI`

- **Flight JSON adapter (`server/providers/cricbuzz.ts`):** fetches public Cricbuzz pages with browser-like UA and 8 s timeout, decoding embedded Next.js App Router `self.__next_f.push([1,"..."])` chunks with a string-aware brace matcher into normalised matches, mini-scores, batting/bowling scorecards, and commentary. Covered by 19 fixture tests (including regression guard: never invent a chase target in innings 1).
- **Single-flight SWR cache (`server/live/cache.ts`):** fresh for `1.8 s`, collapses concurrent misses into one upstream request, serves stale up to `6 h` during background revalidation, and opens a `CircuitBreaker` for `15 s` after `4` failures.
- **Diffed Postgres persistence (`server/services/liveService.ts`):** compares content signatures per match (ignoring `updatedAt`/`fetchedAt`) and only upserts **changed** matches with bounded concurrency (`4`) so Postgres is never hammered every 2.5 s.
- **Cluster-safe polling & Redis L2:** `isFeedPollerWorker()` restricts upstream polling to worker `#0` (or single process). Worker `#0` writes the normalised list to Redis (`krikbuzz:live:list:v1`) and publishes `live_update` events; non-leader workers read L2 first.
- **SSE delivery (`GET /api/live/stream`):** `HomeLiveScores.tsx` subscribes with `EventSource` for instant pushes (15 s keepalives, `X-Accel-Buffering: no`) and automatically falls back to **8 s polling** if SSE disconnects. Clicking any row opens `/match/cb-<id>` (10 s visible-tab refresh).

### 3.2 Real Cricket News Desk on `/`
**Pipeline:** `Cricbuzz News + ESPNcricinfo RSS` -> `Cross-Source Title Dedupe` -> `Postgres` -> `FOR UPDATE SKIP LOCKED Analysis` -> `/api/news*`

- **Dual sources:** every `10 min`, worker `#0` fetches Cricbuzz news pages + ESPNcricinfo's public RSS feed in parallel via `Promise.allSettled`.
- **Cross-source deduplication:** drops duplicate URLs **and** near-identical wire headlines across sources using stop-word-free normalized token Jaccard overlap (`>= 0.75` with `>= 4` shared tokens).
- **Atomic locking (`FOR UPDATE SKIP LOCKED`):** pending rows are claimed inside a transaction (`ai_status = 'processing'`, 2-min stale recovery) so concurrent workers never double-analyse the same article.
- **AI or fallback desk:** under `LLM_MODE=plan2api`, `analyzeNews()` produces validated `{ summary <= 200 chars, category, tags }` (`ai_status = 'ai'`, badge **AI summary**). Under `mock`, `fallbackNewsAnalysis()` classifies into 7 categories (`International`, `IPL`, `T20 Leagues`, `Women`, `Domestic`, `Analysis`, `Other`) (`Desk brief`). Optional `NEWS_RETRY_FALLBACK=true` re-queues old fallback rows once live AI is turned on.

### 3.3 Prediction System & Live Leaderboard
- **3 run buckets:** `0-5`, `6-10`, `11+` (total runs in the over, including extras).
- **Single-source window (`predictionWindow` in `server/domain/cricket.ts`):**
  - Before the first delivery of over `N`: over `N` is open.
  - Once the first delivery is bowled: over `N` locks immediately and over `N+1` opens (during over 19 of innings 1, innings 2 over 0 opens; after innings 2 over 19, closed until next cycle).
- **Race-safe locking (`server/services/predictionService.ts` + `ballService.ts`):**
  - Prediction submit holds **`FOR SHARE`** on `match_state` while balls hold **`FOR UPDATE`**, guaranteeing zero late picks after an over starts.
  - Database **`UNIQUE (user_id, match_id, cycle, innings, over)`** + `ON CONFLICT DO NOTHING` guarantees zero double predictions (`409 ALREADY_PREDICTED`).
- **Exact-once scoring matrix (inside the ball transaction):**
  - Exact bucket = **10 pts**, adjacent bucket (`0-5 <-> 6-10`, `6-10 <-> 11+`) = **3 pts**, opposite (`0-5 <-> 11+`) = **0 pts**.
  - Only `status = 'pending'` rows are scored and summed into `leaderboard_totals`.
  - Early innings ends mark remaining unreachable overs as **`status = 'void'`**.
- **Leaderboard ranking (`DENSE_RANK()`):** `points DESC` -> `exact_hits DESC` -> `scored_count DESC` -> `name ASC`.

### 3.4 Two-Stage Grounded Ball Commentary (`server/services/commentary.ts`)
1. **Stage 1 (instant, 0 ms AI wait):** right after every ball commits, a grounded deterministic line is persisted and broadcast over `/ws` (`source: "fallback"`).
2. **Stage 2 (async AI upgrade):** when `plan2api` is active and not backlogged, after the base write completes (preventing out-of-order overwrites), the LLM generates a refined line. Only if it passes `isGroundedText()` numeric validation is Postgres updated and `/ws` broadcasts `{ type: "commentary", seq, text, source: "ai" }`, replacing the line **live in place**.

### 3.5 Parallel Tool-Calling "Ask the Match" (`server/services/askService.ts`)
- Placed at the **top** of the Match Centre right column (`components/AskPanel.tsx`).
- **Fast deterministic multi-tool planner (`planParallelTools`):** splits compound and comparison questions in `< 1 ms` and runs up to **4 read-only grounded tools concurrently via `Promise.all`**.
- **15 grounded tools:** `current_score`, `run_rate`, `target`, `top_scorer`, `most_wickets`, `batter_stats`, `bowler_stats`, `recent_balls`, `over_runs`, `innings_summary`, `leaderboard_top`, `prediction_window`, `last_wicket`, **`compare_players`** (2 batters, 2 bowlers, batter vs bowler, or auto top-2), and **`compare_teams`** (innings 1 vs 2 with target/RRR).
- **LLM fallback:** only invoked when the deterministic planner matches zero tools, strictly routed to a whitelisted intent (never free-form invented text).
- **Final numeric grounding gate:** every numeric token in the final answer must exist in stored match facts or derived values; out-of-scope questions return `CANONICAL_REFUSAL`.
- **UI trace chips:** shows `Parallel Tools` badge, `parallel xN` / `compare` tags, per-tool execution chips (`tool (ms)`), and total latency.

### 3.6 `/admin` Operator Control Panel & Keep-Alive
- **`/admin`** (`app/admin/page.tsx`, `components/AdminConsole.tsx`, `server/adminPanelAuth.ts`, `server/runtimeControls.ts`): **intentionally separate from the Round 2 Bearer JWT contract** (`robots: noindex`). Uses env-only credentials (`ADMIN_PANEL_USERNAME` default `pranav1632`, `ADMIN_PANEL_PASSWORD` falling back to `ADMIN_PASSWORD`), constant-time SHA-256 comparison, and HMAC-signed `HttpOnly` session cookies. Lets you live-toggle **AI mode (`mock` <-> `plan2api`)**, adjust **ball cadence** (`2s`, `5s`, `15s`, `45s`, `60s`, or custom ms) with immediate simulator wakeup, **pause/resume** the simulator, manually simulate 1 or 6 balls, refresh/re-queue news, and monitor RAM/DB/Redis/WS/AI counts.
- **4-minute keep-alive (`server/services/keepAlive.ts`):** auto-enabled in production when `PUBLIC_URL` starts with `https://`, pings `${PUBLIC_URL}/api/health` every `240 s` to help prevent PaaS idle sleep (pair with a free external 5-min UptimeRobot monitor for guaranteed always-on uptime).

---

## 4. Feature Status vs Round 2 Brief

| # | Requirement | Status | Key files |
|---|---|---|---|
| **M1** | Auth & roles — Bearer JWT, `fan` vs `admin` enforced server-side | **Done** | `app/api/auth/*`, `server/auth.ts` |
| **M2** | Live feed — sequenced balls, legal-balls-only overs, always-on `demo` simulator | **Done** (`SIM_TARGET_MS=2000` live) | `server/services/ballService.ts`, `simulatorLoop.ts` |
| **M3** | Realtime — raw `/ws?matchId=<id>&since=<seq>`, replay before live, dedupe | **Done** | `server/ws/hub.ts`, `hooks/useMatchStream.ts` |
| **M4** | Predictions & leaderboard — `0-5`/`6-10`/`11+`, locked at over start, `10/3/0` | **Done** | `server/services/predictionService.ts`, `PredictionPanel.tsx` |
| **M5** | Fan chat — realtime, `5 / 10 s` (`429` + `Retry-After`), moderation (`422`) | **Done** | `chatService.ts`, `rateLimit.ts`, `moderation.ts` |
| **M6** | Grounded AI — two-stage commentary + parallel tool-calling grounded Ask | **Done** | `commentary.ts`, `askService.ts`, `server/llm/*` |
| **M7** | Product quality — mobile-first light UI, loading/empty/error states, ARIA | **Done** | `components/*`, `app/loading.tsx`, `app/error.tsx` |
| **G1** | Scale WS hub across 2 instances with Redis pub/sub | **Done** | `server/bus.ts`, `server/server.ts`, Redis lease + L2 |
| **G2** | AI innings summary + 3 highlights when innings ends | **Done** | `server/services/summaryService.ts`, `Summaries.tsx` |
| **Bonus** | Wicket push notifications, offline PWA scorecard, voice Ask | **Done** | `pushService.ts`, `public/sw.js`, `AskPanel.tsx` |
| **Bonus** | Wicket push notifications, offline PWA scorecard, voice Ask | **Done** | `pushService.ts`, `public/sw.js`, `AskPanel.tsx` |
| **Extra — Live AI & Graphs** | Real match AI Summary + Win Probability + Score Projection SVG Graph + Momentum Bars + Next-Over Predictor + Ask AI | **Done** | `liveAiService.ts`, `LiveMatchInsights.tsx`, `LiveAskPanel.tsx` |
| **Extra — Optional AI Commentary** | Per-match **Enable AI Commentary** toggle on real matches (**compulsory Bearer sign-in**, off by default) | **Done** | `app/api/live/matches/[id]/commentary-ai/route.ts`, `RealMatchClient.tsx` |
| **Extra — News Desk Digest** | Overall AI briefing across latest stories + 3 takeaways per category + mobile summaries visible | **Done** | `newsService.ts` (`getNewsDigest`), `HomeNews.tsx` |
| **Extra — Personalization & Cookies** | First-party cookie consent (`kb_consent`, `kb_vid`, `kb_country`, `kb_loved_matches`), country-ranked feed & news, match loves | **Done** | `CookieConsent.tsx`, `lib/cookies.ts`, `lib/country.ts`, `analyticsService.ts` |
| **Extra — `/admin` Monitoring & UX** | Login/signup tracking, active visitors, top clicked & loved matches, audience by country, live activity feed; clickable recent balls + live full scorecard; tabbed `/match/demo`; red header notice bar; `Space Grotesk` + `Plus Jakarta Sans` turf-broadcast UI | **Done** | `AdminConsole.tsx`, `Scoreboard.tsx`, `MatchCentre.tsx`, `AiCommentaryNoticeBar.tsx` |

---

## 5. API Contract

Authenticated core routes use `Authorization: Bearer <token>`. Error shape: `{ "error": "<CODE>", "message": "...", "details"?: ... }`.

### 5.1 Required Core Contract

| Method & path | Auth | Input | Success | Errors |
|---|---|---|---|---|
| `GET /api/health` | - | - | `200 {status:"ok", time, simTargetMs, live, news}` | - |
| `POST /api/auth/signup` | - | `{email, password, name}` | `201 {token, user}` (always `fan`) | `400`, `409 EMAIL_EXISTS`, `429 RATE_LIMITED` |
| `POST /api/auth/login` | - | `{email, password}` | `200 {token, user}` | `400`, `401 INVALID_CREDENTIALS`, `429 RATE_LIMITED` |
| `GET /api/auth/me` | Bearer | - | `200 {user}` | `401` |
| `GET /api/matches` | - | - | `200 {matches:[MatchSummary]}` | - |
| `GET /api/matches/:id` | - | - | `200 {match}` | `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/balls` | - | `?since=<seq>&limit=<1..1000>` | `200 {balls:[WireBall]}` strictly `seq > since` | `400`, `404` |
| `WS /ws` | - | `?matchId=<id>&since=<seq>` | `hello`, `ball`, `commentary`, `prediction_*`, `leaderboard`, `chat`, `innings_summary`, `cycle`, `presence` | close `4400` / `4404` / `1013`, HTTP `403` bad prod Origin |
| `POST /api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` | `201 {prediction}` | `400`, `401`, `404`, `409 PREDICTION_LOCKED`, `409 ALREADY_PREDICTED` |
| `GET /api/matches/:id/leaderboard` | optional | - | `200 {leaderboard, me?}` | `404` |
| `POST /api/matches/:id/chat` | Bearer | `{text}` 1-300 chars | `201 {message}` | `400`, `401`, `404`, `422 MESSAGE_BLOCKED`, `429 RATE_LIMITED` |
| `POST /api/matches/:id/ask` | - | `{question}` | `200 {answer, tools, mode, latencyMs}` | `400`, `404`, `429 RATE_LIMITED` |
| `POST /api/matches/:id/simulate` | **Admin** | `{count?: 1..20}` | `200 {ball}` / `{ball, balls}` | `400`, `401`, `403 FORBIDDEN`, `404` |
| `GET /api/matches/:id/summaries` | - | - | `200 {summaries}` | `404` |

### 5.2 Live, News, Push, Ops & Operator Panel Endpoints

| Method & path | Purpose |
|---|---|
| `GET /api/live/matches` | Cached Cricbuzz live match list (`X-Krikbuzz-Cache`, `Server-Timing`, SWR headers) |
| `GET /api/live/stream` | Server-Sent Events (`event: live`) pushing live score list updates with 15 s keepalives |
| `GET /api/live/matches/:id` | Real Cricbuzz match detail (`miniscore`, `scorecard`, `commentary`) |
| `GET /api/live/matches/:id/insights` | Real match grounded AI summary, 3 highlights, win probability, score projection curve, recent overs & next-over model (`?refresh=1`) |
| `POST /api/live/matches/:id/ask` | Real match parallel tool-calling + grounded AI fallback (`{question}`, rate-limited) |
| `POST /api/live/matches/:id/commentary-ai` | **Bearer JWT required (`401` if signed out):** optional AI polish of latest 6 real match commentary lines (cached 2 min) |
| `GET /api/news` / `GET /api/news/categories` | Deduplicated real cricket news desk from Postgres + category counts |
| `GET /api/news/summary` | Grounded AI News Desk Summary briefing + 3 takeaways (`?category=&refresh=1`, cached 5 min) |
| `POST /api/analytics/track` | Records consented first-party activity events (`page_view`, `match_click`, `news_click`, etc.) |
| `GET` / `POST /api/analytics/love` | Match love counts + toggle heart state per visitor/user |
| `GET /api/metrics` | Health & diagnostics: `db`, `redis`, `ws`, `live` cache/breaker, `news` counts, RAM/uptime |
| `GET /api/push/public-key` / `POST /api/push/subscribe` / `unsubscribe` | VAPID web push (SSRF host allowlist, deep-links `/match/<id>`) |
| `POST /api/admin/login` / `logout` / `GET status` / `GET analytics` / `POST controls` / `actions` | Operator panel API (`HttpOnly` cookie, separate from Round 2 JWT auth): live AI toggle, cadence, user/match/country monitoring |

---

## 6. Quick Start (Local)

**Prerequisites:** Node.js 20+ (developed on 22.13), npm, Docker Desktop.

```powershell
git clone https://github.com/Pranav1632/krikbuzz.git
cd krikbuzz
npm install
docker compose up -d          # Postgres on host 5433, Redis on 6379
cp .env.example .env          # fill JWT_SECRET (>= 32 chars), optional keys
npm run dev                   # http://localhost:3000
```

Production build & run:
```powershell
npm run build                 # next build + esbuild -> dist-server/server.mjs
npm start
```

### Environment Variables

| Group | Variables | Notes |
|---|---|---|
| Runtime | `NODE_ENV`, `PORT`, `HOST`, `PUBLIC_URL`, `WEB_CONCURRENCY` | `WEB_CONCURRENCY=1` on Render/2 GB VM; `2` on 8 GB VPS with Redis |
| Data | `DATABASE_URL`, `DATABASE_SSL`, `DATABASE_SSL_INSECURE`, `PG_POOL_MAX`, `REDIS_URL`, `BUS_MODE` | `DATABASE_SSL=true` for Supabase; `DATABASE_SSL_INSECURE=true` only if pooler cert chain fails; blank `REDIS_URL` + `BUS_MODE=local` works single-instance |
| Auth | `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`, `SEED_FAN_EMAIL`, `SEED_FAN_PASSWORD`, `SEED_FAN_NAME` | Change defaults for public deployments; `JWT_SECRET >= 32 chars` |
| Operator Panel | `ADMIN_PANEL_USERNAME`, `ADMIN_PANEL_PASSWORD` | Separate `/admin` login (defaults: `pranav1632`, falls back to `ADMIN_PASSWORD`) |
| AI | `LLM_MODE`, `PLAN2API_KEY`, `PLAN2API_BASE_URL`, `PLAN2API_MODEL`, `PLAN2API_REASONING_EFFORT`, `PLAN2API_MAX_CONCURRENCY`, `PLAN2API_MAX_RPM`, `RAPIDROUTER_API_KEY`, `RAPIDROUTER_BASE_URL`, `RAPIDROUTER_MODEL`, `RAPIDROUTER_MAX_CONCURRENCY`, `RAPIDROUTER_MAX_RPM` | `mock` = grounded templates; `plan2api` = live gateway with automatic Rapid Router fallback, default `3 req/min` per provider (can also toggle live inside `/admin`) |
| Demo pace | `SIM_TARGET_MS` | `2000` satisfies strict `<= 3 s` brief rule (`500`–`60000` ms) |
| Live & News | `LIVE_POLL_MS`, `LIVE_CACHE_FRESH_MS`, `UPSTREAM_TIMEOUT_MS`, `NEWS_POLL_MS`, `NEWS_AI_PER_CYCLE`, `NEWS_RETRY_FALLBACK`, `LIVE_DISABLED`, `NEWS_DISABLED` | Background poller & cache knobs |
| Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Generate via `node -e "console.log(require('web-push').generateVAPIDKeys())"` |
| Keep-Alive & Hardening | `KEEP_ALIVE_ENABLED`, `KEEP_ALIVE_INTERVAL_MS`, `WS_CHECK_ORIGIN`, `WS_ALLOW_ORIGINS`, `WS_MAX_CONNECTIONS_PER_IP`, `ASK_RATE_LIMIT`, `LOGIN_RATE_LIMIT`, `SIGNUP_RATE_LIMIT` | Sensible defaults built in |

> Never commit `.env` or `deploy/.env`. Only `.env.example` and `deploy/env.production.example` (placeholders) are tracked.

> **What is Plan2API?** Plan2API (`https://api.plan2api.com/v1`) is an OpenAI-compatible LLM API gateway used by Krikbuzz to access models (default: `gemini/gemini-4-hydrogen-xhigh`) through a single `Authorization: Bearer <PLAN2API_KEY>` endpoint. When `RAPIDROUTER_API_KEY` is configured, **Rapid Router** (`https://rapidrouter.ai/api/v1`, default `google/gemma-4-31b-it:free`) acts as an automatic fallback whenever Plan2API fails, times out, or returns invalid JSON (and runs standalone if `PLAN2API_KEY` is unset). Because both speak the standard `/chat/completions` schema, either can be swapped for any OpenAI-compatible provider via env vars.

---

## 7. Verification Summary (26–27 Dec 2026)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | exit `0` |
| `npm run build` | Next.js 16.5.3 (incl. `/admin`, `/api/admin/*`, `/api/live/stream`) + `dist-server/server.mjs` (`145.7 kb`) |
| `npm test` | **171 tests across 9 files** passing (latest runs: full suite 167/167 before +1 in `api.test.ts` -> 21/21 & +3 in `hardening.test.ts` -> 12/12) |
| `npm run verify:live` (local, `SIM_TARGET_MS=2000`) | **44 / 44 passed** (natural 2 s cadence, no admin pumping) |
| `npm run loadtest` (local, 50 WS clients, `2000 ms`) | **50 / 50 clients**, **350 deliveries**, 0 dupes, 0 gaps, avg **9.9 ms** / p50 **6 ms** / p95 **33 ms** |
| `docker build -t krikbuzz-live:test .` + smoke container | exit `0`, 0 vulnerabilities, non-root `USER nextjs`, `/api/health`, `/api/metrics`, `/api/live/stream` all 200 |
| Live Render (`https://krikbuzz-aqtn.onrender.com`) | All endpoints & pages **200**, 34 live matches, 36 news stories, SSE live, push enabled, `verify:live` **42 / 44** (proxy drops `4400`/`4404` close codes), `loadtest` **50 / 50**, 350 deliveries, 0 dupes, 0 gaps, p50 **0 ms** |

Details: [`docs/TEST_RESULTS.md`](./docs/TEST_RESULTS.md).

---

## 8. Trade-offs & Known Limitations

- **Live hosting (Render Free):** Sleeps after 15 min idle without external traffic (`keepAlive.ts` pings every 4 min; pair with a free 5-min UptimeRobot monitor to guarantee zero sleep). Shared 0.1 vCPU adds tail latency during bursts of 50 simultaneous TLS+WS connections. Render's proxy also swallows immediate `4400`/`4404` WS close frames.
- **Cricbuzz upstream:** Uses scraped Next.js flight JSON rather than a paid official API (zero-cost prototype trade-off, mitigated by SWR cache + circuit breaker + Postgres snapshots).
- **LLM latency:** `gemini/gemini-4-hydrogen-xhigh` is a reasoning model (~5.7–10+ s even with `reasoning_effort=low`), so strict 7–10 s timeouts sometimes fall back cleanly to deterministic lines. Swap `PLAN2API_MODEL` to a faster non-reasoning model for higher `source: "ai"` hit rates.
- **Auth tokens:** Bearer JWTs stored in `localStorage` for the Round 2 contract (no server-side refresh/revocation yet). `/admin` uses separate `HttpOnly` signed cookies.
- **Interactive features on real matches:** Real matches now include AI Summary, Win Probability, Score Projection graphs, Next-Over Predictor, parallel Ask AI, Match Loves, and optional sign-in AI Commentary; full multiplayer predictions + live chat rooms for real fixtures are on the roadmap below.

---

## 9. Deployment Options

1. **Render + Supabase Postgres (currently live):** `https://krikbuzz-aqtn.onrender.com` — Docker web service, `BUS_MODE=local`, `DATABASE_SSL=true`, `DATABASE_SSL_INSECURE=true`, `SIM_TARGET_MS=2000`.
2. **Oracle Cloud Always Free ARM + Supabase + Caddy + Redis:** ready-to-run artifacts in `Dockerfile`, `deploy/docker-compose.prod.yml`, `deploy/Caddyfile` (SSE `flush_interval -1`), `deploy/env.production.example`, and [`deploy/oracle-setup.md`](./deploy/oracle-setup.md).

---

## 10. Walkthrough Prep — Key Engineering Answers

- **How does a reconnecting fan never miss a ball?** Client tracks highest `seq` and opens `/ws?matchId=demo&since=<lastSeq>`. The hub joins the room *before* querying Postgres so live frames during replay are buffered; replays all `seq > since` ascending; then flushes buffered events dropping `seq <= lastReplayed`.
- **How do we stop AI from inventing stats?** Two layers: (1) Ask uses deterministic tool-calling + intent routing rendered strictly from stored DB facts (LLM never writes free-form stats); (2) commentary, summaries, news, and Ask all pass a **numeric grounding whitelist validator** (`isGroundedText`) before persistence/display.
- **What breaks first at 100,000 fans?** Single-VM Node WS memory/CPU & JSON fan-out, Postgres pool + `match_state` `FOR UPDATE`/`FOR SHARE` lock contention, LLM gateway concurrency slots, and in-memory push fan-out. Fix: split WS gateway nodes (Go / uWebSockets.js), CDN edge caching for read-heavy score JSON, Redis Streams + `ZSET` leaderboards, PgBouncer + read replicas, and BullMQ durable queues.

---

## 11. AI Usage Log

Runtime AI and development-time AI assistance are documented in [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md). No credentials or secrets are tracked in source, docs, or git history.

---

## 12. Engineering & Scalability Patterns Implemented

- **Database Connection Pooling (2 layers):**
  - App-side `pg.Pool` singleton in `server/db.ts` (`globalThis.__kbPool`, `max: PG_POOL_MAX`, `idleTimeoutMillis: 10s`, `connectionTimeoutMillis: 8s`, TLS cert verification by default, pool stats exposed in `/api/metrics` and `/admin`).
  - External managed pooler in production via **Supabase Supavisor** (port `6543`, multiplexing up to 200 concurrent clients over shared backend connections).
- **Caching (L1 + L2 + Single-Flight SWR):** in-memory `SingleFlightCache` (`server/live/cache.ts`) coalescing concurrent misses, serving stale during background refresh, backed by Redis L2 (`krikbuzz:live:list:v1`) and 30 s WS room-existence cache.
- **ACID, Idempotency & Indexing:** `withTransaction()` (`BEGIN`/`COMMIT`/`ROLLBACK`), `UNIQUE (match_id, seq)`, `UNIQUE (user_id, match_id, cycle, innings, over)`, `FOR UPDATE SKIP LOCKED` job claiming on `news_articles`, `ON CONFLICT` upserts, and 12+ targeted B-tree indexes across `balls`, `predictions`, `chat_messages`, `news_articles`, and `user_events`.
- **Resilience & Rate Limiting:** Cricbuzz `CircuitBreaker` (`closed` → `open` → `half-open`), deterministic template fallbacks on LLM timeout/grounding failure, atomic Redis Lua sliding-window rate limiter across chat (`5/10s`), Ask (`12/min`), login (`10/min`), signup (`5/10min`), analytics (`60/min`), and loves (`30/min`).
- **AI Scope & Latency Split:** `/admin` AI toggle controls **per-ball commentary only** (tight `6 s` timeout so live feeds never stall). Non-commentary AI (innings summaries, live match briefings, news digests, Ask fallback, moderation Layer-2) always uses `getMandatoryLlmProvider()` with generous `20–35 s` timeouts, sharing one global `PLAN2API_MAX_CONCURRENCY` pool.
- **Security & Privacy:** `JWT` (HS256) + `bcrypt` (10 rounds), server-enforced RBAC, timing-equalized login, `Zod` validation, HMAC-signed `HttpOnly` `/admin` cookies, WS `Origin` check + per-IP connection cap, Web Push SSRF allowlist, NFKC chat moderation, and transparent first-party cookie consent (`kb_vid` only set after opt-in).
- **Reverse Proxy & Compression:** Multi-stage non-root `Dockerfile` + `deploy/Caddyfile` with `zstd`/`gzip` compression, SSE `flush_interval -1`, and HSTS headers.

---

## 13. Future Integration & 100k-Fan Roadmap

| Phase | Planned Integration | Why / Impact |
|---|---|---|
| **Near-Term (Product)** | Multiplayer predictions, live leaderboard & fan chat rooms on real `cb-<id>` matches | Unified match adapter so real international/IPL fixtures get the full `/match/demo` experience |
| **Near-Term (Data)** | Official licensed cricket API (e.g., Sportradar / EntitySport / CricAPI paid tier) | Replaces scraped flight-JSON adapter with SLA-backed ball-by-ball webhooks |
| **Near-Term (Auth & UX)** | Refresh-token rotation + server-side session revocation (`HttpOnly` refresh cookie), dark mode toggle, keyboard shortcuts, saved favorite teams | Hardens auth lifecycle and boosts repeat-fan engagement |
| **Scale (10k–100k fans)** | Dedicated WebSocket gateway fleet (`uWebSockets.js` / Go) behind Redis Streams or NATS Pub/Sub | Removes Node single-process fan-out CPU/RAM bottleneck |
| **Scale (Database)** | Dedicated PgBouncer + Postgres read replicas + Redis `ZSET` live leaderboards | Isolates replay/leaderboard reads from `match_state` write locks |
| **Scale (Async Jobs)** | **BullMQ** (Redis) or **Kafka** for AI commentary, news analysis, and push notification fan-out | Durable retries, dead-letter queues, and zero request-path blocking |
| **Scale (Edge / Search)** | CDN edge caching (`s-maxage` + `stale-while-revalidate`) for `/api/live/*`, PostgreSQL Full-Text Search / **Meilisearch** for news & match archive | Sub-50 ms global reads and instant search across historical matches |
| **Observability & QA** | **Prometheus + Grafana** dashboards + **OpenTelemetry** tracing + **k6** 10k–100k WS load tests + automated visual regression tests | Real-time p95/p99 latency alerts, error budgets, and CI regression gates |
| **API Evolution** | Versioned public API (`/api/v1/*`) + OpenAPI / Swagger spec alongside fixed Round 2 contract routes | Enables safe mobile-app (React Native / Flutter) integrations without breaking clients |
