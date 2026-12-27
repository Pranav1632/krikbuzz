# Krikbuzz

**A cricket portal with real live scores, a real cricket news desk, and an interactive Match Centre with grounded AI.**

Built for **AccioJob India AI Open - Full Stack Developer (Build)**.

- **Live link:** https://krikbuzz-aqtn.onrender.com (Render Docker + Supabase Postgres, `SIM_TARGET_MS=2000`, `LLM_MODE=mock`)
- **Architecture deep dive:** [`ARCHITECTURE.md`](./ARCHITECTURE.md)
- **Walkthrough / demo script:** [`docs/WALKTHROUGH.md`](./docs/WALKTHROUGH.md)
- **Test evidence:** [`docs/TEST_RESULTS.md`](./docs/TEST_RESULTS.md)
- **AI usage log:** [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md)

---

## 1. What the product is today

Krikbuzz has two halves that share one backend:

| Surface | Route | What it is |
|---|---|---|
| **Cricket portal home** | `/` | Clean white, Cricbuzz-style editorial page: real live scores from Cricbuzz (All / Live / Upcoming / Completed tabs), a real cricket news desk (scraped -> AI-summarised -> categorised, with category tabs), and a sidebar card that jumps into the demo Match Centre. |
| **Interactive Match Centre (demo)** | `/match/demo` | The full realtime product: ball-by-ball WebSocket feed with reconnect replay, over predictions (10 / 3 / 0 points), live leaderboard, moderated fan chat, grounded "Ask the match" with voice input/read-aloud, AI innings summaries with 3 highlights, admin ball simulation, PWA offline scorecard, wicket push alerts. |
| **Real match centre** | `/match/cb-<id>` | Live Cricbuzz match detail: score header, mini-score (at the crease, chase equation, last 5 overs), full scorecard tables and ball-by-ball commentary, refreshed every 10 s. |

The frontend was **redesigned from a dark glassmorphism theme to a light, editorial cricket portal** (white cards, slate ink, a single brand red `#d81f26`, tabular numerals, compact tables). All original panels, aria labels and test hooks were preserved.

### Status at a glance

| Area | State | Notes |
|---|---|---|
| Core contract (M1-M7, G1, G2) | **Built + verified** | 167 unit/integration tests (9 files), 44/44 black-box contract checks at `SIM_TARGET_MS=2000`, 50-client WS load test (0 dupes/gaps, p95 33 ms). See [`docs/TEST_RESULTS.md`](./docs/TEST_RESULTS.md). |
| Real live scores (Cricbuzz) | **Built + verified locally** | Worker-0 poller, SWR cache + Redis L2, circuit breaker, diffed Postgres snapshots, `/api/live/matches*`, **`/api/live/stream` (SSE)** with polling fallback, real match pages. |
| Real cricket news desk | **Built + verified locally** | Cricbuzz news pages + ESPNcricinfo RSS -> cross-source title dedupe -> `FOR UPDATE SKIP LOCKED` AI/fallback processing -> `/api/news*`. |
| Light white frontend redesign | **Built + browser-QA'd** | Portal home, demo Match Centre, real match detail; desktop + mobile screenshots, zero horizontal overflow, zero console errors. |
| Bonus: PWA, push, voice | **Built + browser-QA'd** | Installable PWA, service worker network-first shell + offline snapshot restore, VAPID web push (deep-links `/match/<id>`, host-allowlisted SSRF protection), Web Speech voice Ask + read-aloud. |
| AI provider (Plan2API) | **Built, currently paused** | `LLM_MODE=mock` right now (AI calls paused by the operator). Live smoke test on 26 Dec verified auth/grounding (2/6 passed within strict 7-10 s timeouts; 4/6 timed out on gateway latency -> clean fallback). Every AI feature has a deterministic grounded fallback. |
| Hardening & security | **Built + tested** | Sliding-window rate limits on `/ask`, `/login`, `/signup` (`429` + `Retry-After`), WS origin check + per-IP cap + 30 s `matchExists` cache, strict DB TLS verification by default, Unicode/obfuscation moderation hardening, global retention pruning. |
| Deployment | **Live on Render + Supabase** | https://krikbuzz-aqtn.onrender.com (Docker web service, Singapore + Supabase Postgres, `SIM_TARGET_MS=2000`, push enabled, SSE streaming). Oracle Cloud + Caddy artifacts remain in `deploy/` as a VPS alternative. |
| Demo pace | **`2000 ms` in prod example / `45000 ms` local** | `deploy/env.production.example` defaults to `SIM_TARGET_MS=2000` (strict `<= 3 s` Round 2 brief cadence); local `.env` uses `45000` for calmer manual demos. One env knob. |

---

## 2. Architecture - what has been built so far

### 2.1 System diagram

```
                            ┌───────────────────────────────────────────────────────────────┐
   Browser (desktop /       │  One Node process tree (or WEB_CONCURRENCY cluster workers)   │
   mobile / installed PWA)  │                                                               │
        │                   │  ┌────────────────────────┐     ┌──────────────────────────┐  │
        │  HTTP (SSR + RSC) │  │  Next.js 16 App Router │     │  Raw `ws` WebSocket hub  │  │
        ├──────────────────►│  │  - pages (/, /match/*) │     │  /ws?matchId=&since=     │  │
        │                   │  │  - API route handlers  │     │  replay -> live buffer   │  │
        │  WebSocket /ws    │  └───────────┬────────────┘     └────────────┬─────────────┘  │
        ├──────────────────►│              │                               │                │
        │                   │              └───────────────┬───────────────┘                │
        │                   │                              │ in-process bus               │
        │                   │  ┌───────────────────────────▼───────────────────────────┐    │
        │                   │  │ services: ball, prediction, chat, ask, summary,       │    │
        │                   │  │ moderation, push, live, news, rateLimit, simulatorLoop │    │
        │                   │  └───────┬───────────────────────┬──────────────┬─────────┘    │
        │                   │          │                       │              │              │
        │                   │  ┌───────▼────────┐   ┌──────────▼────────┐  ┌──▼───────────┐  │
        │                   │  │ Postgres (pg)  │   │ Redis (ioredis)   │  │ Upstreams    │  │
        │                   │  │ schema below   │   │ pub/sub, lease,   │  │ Cricbuzz     │  │
        │                   │  │                │   │ chat rate limit   │  │ ESPNcricinfo │  │
        │                   │  └────────────────┘   └───────────────────┘  │ Plan2API     │  │
        │                   │                                               └──────────────┘  │
        │                   └───────────────────────────────────────────────────────────────┘
        │
        └── Service worker (public/sw.js): network-first navigation cache, static cache-first,
            offline snapshot in localStorage, web-push handler
```

- **One HTTP server, two protocols.** `server/server.ts` wraps Next.js and upgrades `/ws` requests to the custom `ws` hub. Everything else (SSR, RSC, REST) goes to Next.
- **Single or clustered.** `WEB_CONCURRENCY=1` by default; `WEB_CONCURRENCY=2` forks two workers sharing Postgres + Redis (event bus fan-out, simulator leader lease, chat rate limiter). Round-robin cluster scheduling is forced for even WS distribution.
- **Always-on simulator for the demo match.** `simulatorLoop.ts` ticks with a Redis leader lease (in-process fallback when Redis is absent), calls `simulateBalls('demo', 1)`, which commits a ball, publishes WS events, scores predictions and triggers the async commentary/summary/push jobs.
- **Real data is polled in the background, served from cache.** Both the Cricbuzz live-score poller and the news poller start with the server (and are no-ops with `LIVE_DISABLED=true` / `NEWS_DISABLED=true` in tests).

### 2.2 Request paths

**A. Demo match - a ball's journey**

1. `simulatorLoop` (or an admin `POST /api/matches/demo/simulate`) calls `simulateBalls` -> `ballService.commitBall`.
2. Inside one Postgres transaction it locks the match row, applies cricket rules (`server/domain/cricket.ts`: runs, extras, wickets, over/innings/cycle transitions), inserts the ball, updates match state/prediction window, scores the finished over's predictions and leaderboard inside the same transaction.
3. After commit: Redis/in-process bus publishes `{type:'ball', ...}`; the WS hub fans it out (replay buffer + room).
4. Async side-jobs run off the hot path: grounded commentary (`commentary.ts`), innings summary when an innings ends (`summaryService.ts`), wicket push notification, retention trim.
5. Fast path for REST: `GET /api/matches/:id/balls?since=<seq>`; WS replay is strictly ascending before live frames, with a buffer/dedupe rule so a ball is never repeated out of order.

**B. Real live scores - Cricbuzz**

1. `startLivePoller()` polls the Cricbuzz live-score page every `LIVE_POLL_MS` (2500 ms default). `server/providers/cricbuzz.ts` decodes Next.js "flight" JSON embedded in the HTML (no undocumented API keys) into a normalised `CbLiveMatch[]`.
2. `server/services/liveService.ts` keeps the list in a **`SingleFlightCache`** (fresh ~1.8 s, stale up to 6 h) with **stale-while-revalidate** and a **circuit breaker** (4 failures -> open 15 s). Upstream failure never surfaces as an error if a stale/snapshot payload exists.
3. Every change is mirrored into the Postgres `live_matches` table (`payload`, `detail`, `change_seq`, `last_changed_at`) so a cold restart still has a durable snapshot.
4. `GET /api/live/matches` returns `{matches, meta}` (cache = fresh/stale/snapshot/miss, stats, byGroup counts). `GET /api/live/matches/:id` returns `{match, meta}` with header, miniscore, full scorecard and recent commentary; detail is cached per id by its own `SingleFlightCache` (same fresh ~1.8 s / stale up to 6 h window, 64 entries, coalesced concurrent fetches) and fetched from the Cricbuzz scores + scorecard pages in parallel, with its own circuit breaker.
5. Pages call `getLiveMatchesForPage()` / `getLiveMatchDetailForPage(id)` for server-rendered first paint; client components (`HomeLiveScores`, `RealMatchClient`) then re-poll every 8-10 s only while the tab is visible.

Key correctness details already fixed and covered by tests:

- Team name extraction from the page header, venue/toss, format-aware `maxOvers` (T20 = 20, ODI = 50, others null).
- Chase equation derived from score + explicit target; **no invented target in the first innings** when Cricbuzz sends `target: null` and `remRunsToWin: 0`.
- Batsmen sorted by batting order with striker/non-striker flags; bowlers in bowling order; scorecard rows normalised across Cricbuzz's two team-object shapes (`{id,name,shortName}` vs `{teamId,teamName,shortName}`).

**C. Real news - scrape -> AI desk -> Postgres**

1. `startNewsPoller()` every `NEWS_POLL_MS` (10 min default) scrapes Cricbuzz news pages plus the ESPNcricinfo RSS feed (`fetchCricbuzzNews`, `fetchEspnNews` in `cricbuzz.ts`).
2. `upsertNewsItems` dedupes by source + external id and stores raw `title`, `excerpt`, `url`, `image_url`, source, published timestamp.
3. Pending rows (`ai_status='pending'`) are picked up in batches of `NEWS_AI_PER_CYCLE` (6 default). With a live provider, `analyzeNews` asks for `{summary (<=200 chars), category, tags}` in strict JSON; the output must pass `validateNewsAnalysis` (summary grounded in the title/excerpt, valid category from the fixed list, 1-5 tags that actually appear in the text). Otherwise `fallbackNewsAnalysis` runs: deterministic summary from the excerpt, keyword categorisation, derived tags.
4. `ai_status` becomes `ai` or `fallback`; articles are served newest-first from Postgres: `GET /api/news?category=&limit=&source=`, plus `GET /api/news/categories` with per-category counts and `GET /api/metrics` with news/live health.
5. The white portal home (`HomeNews.tsx`) renders a lead story + list, category tabs (All, International, IPL, T20 Leagues, Women, Domestic, Analysis, Other), image fallbacks and relative timestamps. Client re-polls every 5 minutes.

**D. Grounded AI layer**

- Single `LlmProvider` interface (`server/llm/types.ts`) with two implementations: `MockProvider` (deterministic templates, used by tests and whenever AI is paused) and `Plan2ApiProvider` (`server/llm/plan2api.ts`, OpenAI-compatible chat-completions gateway via the official `openai` SDK).
- Plan2API settings (all env-tunable): base `https://api.plan2api.com/v1`, model `gemini/gemini-4-hydrogen-xhigh`, `reasoning_effort=low` (measured ~3 s vs ~42 s at gateway default), `PLAN2API_MAX_CONCURRENCY=3` (gateway free plan allows 4; one slot kept as headroom), `response_format: json_object` with one retry without it if a model rejects JSON mode, and per-call hard deadlines that include queue time (commentary 10 s, summary 15 s, moderation 7 s, Ask routing 8 s, news 9 s).
- Every model output is validated: commentary must contain only numbers present in the ball payload; summaries must be grounded and have exactly 3 highlights; Ask may only route to a whitelisted intent and the answer text is composed from stored match facts; unknown/future/other-match questions return a canned refusal. Any failure returns `null` and the caller falls back to templates, so **AI can never block the live feed**.
- Current runtime mode: **`LLM_MODE=mock`** (operator paused AI calls on 26 Dec). Switching back to Plan2API is `.env` + restart: `LLM_MODE=plan2api` and a valid `PLAN2API_KEY` (never committed).

### 2.3 Frontend map (light edition)

| Area | Files |
|---|---|
| Theme + shell | `app/globals.css` (Tailwind v4 `@theme`: `ink #0f172a`, `paper #f6f7f9`, `line #e2e8f0`, `brand #d81f26`, `brand-dark #b3141b`, `brand-soft #fef2f2`), `app/layout.tsx` (light metadata, white theme color, `colorScheme: 'light'`), `app/manifest.ts`, `app/icon.svg`, `app/loading.tsx`, `app/error.tsx` |
| Portal home | `app/page.tsx` (server, parallel loads live/news/categories/demo summary), `components/SiteHeader.tsx`, `SiteFooter.tsx`, `BrandLogo.tsx`, `SectionTitle.tsx` |
| Portal sections | `components/HomeLiveScores.tsx` (tabs All/Live/Upcoming/Completed, rows link to `/match/{id}`, 8 s poll), `components/HomeNews.tsx` (lead story, tabs, category API, 5 min poll), `components/DemoMatchCard.tsx` (live score snippet, 7 s poll, link to `/match/demo`) |
| Demo Match Centre | `app/match/demo/page.tsx` (server loader) -> `components/MatchCentre.tsx` with `Header`, `Scoreboard`, `BallFeed`, `Summaries`, `PredictionPanel`, `Leaderboard`, `ChatPanel`, `AskPanel`, `AuthModal`, `OfflineBanner`, `PwaProvider` |
| Real match centre | `app/match/[id]/page.tsx` (server, `/match/demo` redirects to the demo page) -> `components/RealMatchClient.tsx` (header, state pill, mini-score, scorecard tables, commentary, 10 s poll, cached-snapshot notices) |
| Hooks + client libs | `hooks/useMatchStream.ts` (WS + reconnect + REST resync + offline snapshot mirror), `hooks/usePushNotifications.ts`, `lib/api.ts`, `lib/format.ts`, `lib/offline.ts`, `lib/portal-types.ts` |
| PWA | `public/sw.js` (network-first navigation, cache-first static, push + notificationclick handler, light offline fallback), `public/icons/*`, `app/manifest.ts` |

Server payload types for the portal are mirrored client-safe in `lib/portal-types.ts` so client components never import server code.

### 2.4 Data model (Postgres, raw SQL via `pg`)

| Table | Purpose |
|---|---|
| `users` | Fans + admins, bcrypt password hashes, role (`fan` / `admin`) never accepted from request bodies |
| `matches` | Match row + JSON state (teams, innings, score, striker/bowler, prediction window) keyed `id` (`demo` for simulator) |
| `balls` | Every ball (`seq` per match, unique on match+seq), score snapshot, commentary fields, `cycle`; retained per policy |
| `predictions` | One row per fan per innings+over with bucket, points, result; unique constraints prevent double picks |
| `chat_messages` | Accepted chat messages with author; retained (last 200/match) |
| `innings_summaries` | AI/fallback innings summary + highlights JSON per cycle+innings |
| `push_subscriptions` | VAPID web-push subscriptions per user/endpoint |
| `live_matches` | Durable snapshot of Cricbuzz matches (`payload`, `detail`, `change_seq`, `last_changed_at`) |
| `news_articles` | Scraped + AI-analysed news (`source`, `external_id`, `title`, `excerpt`, `summary`, `category`, `tags`, `ai_status`, `url`, `image_url`, `published_at`) |

Schema is applied idempotently on every boot (`applySchema`) and the demo match + seed accounts are ensured by `seedDatabase()`.

### 2.5 Realtime protocol (unchanged contract)

- `GET /ws?matchId=<id>&since=<seq>`: no `since` = live only; `since=n` replays every retained ball with `seq > n` ascending, then live events. Live frames arriving during replay are buffered and de-duplicated past the last replayed `seq`.
- Close codes: `4400` bad params, `4404` unknown match, `1013` slow consumer. App-level `{"type":"ping","t":...}` -> `{"type":"pong","t":...,"serverTime":...}`.
- Server -> client message types: `hello`, `ball` (flat wire ball), `commentary`, `prediction_window`, `prediction_result`, `leaderboard`, `chat`, `innings_summary`, `cycle`, `presence`. Full field lists are in [`ARCHITECTURE.md`](./ARCHITECTURE.md).

### 2.6 Bonus features (built)

- **PWA / offline scorecard:** installable manifest + custom service worker; `useMatchStream` mirrors `{match, balls, chat, summaries}` into `localStorage` (debounced) and restores it read-only when the page loads offline (`OfflineBanner`, disabled Ask/predict, cached leaderboard). Back online -> WS reconnect with `since=lastSeq`.
- **Wicket push notifications:** `web-push` with VAPID keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), `/api/push/public-key`, `/api/push/subscribe`, `/api/push/unsubscribe`, subscriptions stored in Postgres, wicket balls trigger a push to subscribers of that match, service worker `push` + `notificationclick` handlers, UI bell in the demo header with graceful errors (e.g. private browsing).
- **Voice Ask:** Web Speech API mic button (`Ask by voice`) + per-answer and global read-aloud toggles, with explicit fallbacks when the browser denies mic access or lacks support.

---

## 3. Feature status vs brief

| # | Requirement | Status | Where |
|---|---|---|---|
| M1 | Auth & roles - signup/login (Bearer JWT), fan vs admin enforced server-side | **Done** | `app/api/auth/*`, `server/auth.ts` |
| M2 | Live ball-by-ball - raw WS `/ws`, REST `/balls?since=`, always-on `demo` simulator, loops forever | **Done** (pace knob: 45 s default, `SIM_TARGET_MS=2000` for <= 3 s) | `server/ws/hub.ts`, `server/services/simulatorLoop.ts` |
| M3 | Realtime + reconnect replay - `since` cursor, ascending replay before live, dedupe, no gaps | **Done** | `server/ws/hub.ts`, `hooks/useMatchStream.ts` |
| M4 | Predictions & leaderboard - buckets `0-5` / `6-10` / `11+`, 10 / 3 / 0 pts, locked at over start, one pick per over, live leaderboard | **Done** | `server/services/predictionService.ts`, `components/PredictionPanel.tsx`, `Leaderboard.tsx` |
| M5 | Chat - realtime, 5 msgs / 10 s (`429` + `Retry-After`), AI moderation (`422`) that allows ordinary banter | **Done** | `server/services/chatService.ts`, `rateLimit.ts`, `moderation.ts` |
| M6 | Grounded AI - per-ball commentary (async, fallback) + grounded Ask with canonical refusal | **Done** | `commentary.ts`, `askService.ts`, `server/llm/*` |
| M7 | Product quality - mobile-first responsive UI, loading/empty/error states, ARIA, presence/latency | **Done**, restyled light | `components/*`, `app/loading.tsx`, `app/error.tsx` |
| G1 | WS hub across 2 instances with Redis pub/sub | **Done** | `server/bus.ts`, `server/server.ts`, simulator lease |
| G2 | AI innings summary + 3 highlights when an innings ends | **Done** | `server/services/summaryService.ts`, `Summaries.tsx` |
| Bonus | Push notifications for wickets, PWA offline scorecard, voice Ask | **Done** | `server/services/pushService.ts`, `public/sw.js`, `hooks/usePushNotifications.ts`, `AskPanel.tsx` |
| New | Real live scores (Cricbuzz) with cached backend + real match pages | **Done** | `server/providers/cricbuzz.ts`, `server/live/cache.ts`, `server/services/liveService.ts`, `app/api/live/*`, `app/match/[id]/*` |
| New | Real cricket news desk (scrape -> AI/fallback -> categories) | **Done** | `server/services/newsService.ts`, `server/llm/news.ts`, `app/api/news/*`, `HomeNews.tsx` |
| New | Light white editorial redesign | **Done** | `app/globals.css`, portal home, match centre components |

---

## 4. API contract

All REST JSON responses send `Cache-Control: no-store` unless noted (live/news endpoints send short public cache headers + `stale-while-revalidate`). Authenticated routes use `Authorization: Bearer <token>`. Error shape: `{ "error": "<CODE>", "message": "...", "details"?: ... }`.

### 4.1 Core (required contract)

| Method & path | Auth | Input | Success | Errors |
|---|---|---|---|---|
| `GET /api/health` | - | - | `200 {status:"ok", time, simTargetMs, live, news}` | - |
| `POST /api/auth/signup` | - | `{email, password, name}` | `201 {token, user}` (role `fan`) | `400`, `409 EMAIL_EXISTS`, `429 RATE_LIMITED` |
| `POST /api/auth/login` | - | `{email, password}` | `200 {token, user}` | `400`, `401 INVALID_CREDENTIALS`, `429 RATE_LIMITED` |
| `GET /api/auth/me` | Bearer | - | `200 {user}` | `401` |
| `GET /api/matches` | - | - | `200 {matches:[MatchSummary]}` | - |
| `GET /api/matches/:id` | - | - | `200 {match}` (summary, `recentBalls`, `summaries`, prediction window) | `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/balls` | - | `?since=<seq>&limit=<1..1000>` | `200 {balls:[WireBall]}` strictly `seq > since`, ascending | `400`, `404` |
| `WS /ws` | - | `?matchId=<id>&since=<seq>` | see protocol | close `4400` / `4404` / `1013`, HTTP `403` bad prod Origin |
| `POST /api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` (`bucket` in `"0-5" \| "6-10" \| "11+"`, 0-based over) | `201 {prediction}` | `400`, `401`, `404`, `409 PREDICTION_LOCKED`, `409 ALREADY_PREDICTED` |
| `GET /api/matches/:id/leaderboard` | optional | - | `200 {leaderboard, me?}` | `404` |
| `POST /api/matches/:id/chat` | Bearer | `{text}` 1-300 chars | `201 {message}` | `400`, `401`, `404`, `422 MESSAGE_BLOCKED`, `429 RATE_LIMITED` + `Retry-After` |
| `POST /api/matches/:id/ask` | - | `{question}` | `200 {answer}` | `400`, `404`, `429 RATE_LIMITED` + `Retry-After` |
| `POST /api/matches/:id/simulate` | **Admin** | `{count?: 1..20}` | `200 {ball}` / `{ball, balls}` | `400`, `401`, `403 FORBIDDEN`, `404` |
| `GET /api/matches/:id/summaries` | - | - | `200 {summaries:[{cycle, innings, summary, highlights[3], source}]}` | `404` |

### 4.2 New live / news / ops endpoints

| Method & path | Query | Success payload (types in `lib/portal-types.ts`) | Cache headers |
|---|---|---|---|
| `GET /api/live/matches` | - | `{matches: LiveMatch[], meta: {cache: 'fresh'\|'stale'\|'snapshot'\|'miss', stale, fetchedAt, stats: {hits, misses, coalesced, staleServed, errors, upstreamCalls, upstreamErrors, totalUpstreamMs}, byGroup}}` | `public, max-age=1, stale-while-revalidate=5` + `X-Krikbuzz-Cache` + `Server-Timing` |
| `GET /api/live/stream` | - | Server-Sent Events (`event: live`) pushing normalised list updates immediately with 15 s keepalives; clients fall back to 8 s polling | `no-cache, no-transform` + `X-Accel-Buffering: no` |
| `GET /api/live/matches/:id` | id = `cb-<cricbuzzId>` or bare numeric id | `{match: LiveMatchDetail, meta}` - header (series, match desc, status, venue, toss, teams), `scores[]`, `miniscore` (striker/non-striker/bowler, target, runsNeeded, ballsRemaining, CRR/RRR, partnership, lastWicket, recentOvsStats), `scorecard[]`, `commentary[]` | `public, max-age=1, stale-while-revalidate=5` + `X-Krikbuzz-Cache` + `Server-Timing` |
| `GET /api/news` | `category` (one of the 7 fixed names), `limit` (positive int, capped), `source` | `{articles: NewsArticle[], total, category, meta: {aiCount, fallbackCount, pending, lastIngestAt, ...}}` | `public, max-age=15, stale-while-revalidate=60` + `X-Krikbuzz-News-Filter` |
| `GET /api/news/categories` | - | `{categories: [{name, count}], total, meta}` | `public, max-age=15, stale-while-revalidate=60` |
| `GET /api/metrics` | - | `{status, time, pid, uptimeSec, memoryMb, db: {totalCount, idleCount, waitingCount}, redis: {enabled, status}, ws: {connections, rooms}, live: {...}, news: {...}}` | no-store |
| `GET /api/push/public-key` | - | `{enabled, publicKey}` | - |
| `POST /api/push/subscribe` | Bearer + `{subscription}` | `201 {subscription}` | - |
| `POST /api/push/unsubscribe` | Bearer + `{endpoint}` | `200 {ok:true}` | - |

### 4.3 WebSocket messages

`hello` (instance, matchId, seq, since) | `ball` (flat wire ball: seq, cycle, innings, over, ballInOver, legalBallNo, runs, batRuns, extraRuns, extraType, isLegal, isWicket, wicketType, dismissed, batter, nonStriker, bowler, score{runs,wickets,overs,legalBalls,runRate}, commentary, commentarySource, createdAt, publishedAt) | `commentary` | `prediction_window` | `prediction_result` | `leaderboard` | `chat` | `innings_summary` | `cycle` | `presence` (every 2 s: total + rooms).

---

## 5. Quick start

**Prerequisites:** Node.js 20+ (developed on 22.13), npm, Docker Desktop (or Postgres 16 + Redis 7).

```bash
git clone https://github.com/Pranav1632/krikbuzz.git
cd krikbuzz
npm install
docker compose up -d          # Postgres on host 5433, Redis on 6379

cp .env.example .env
# set JWT_SECRET (>= 32 chars):  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# optional: ADMIN_EMAIL / ADMIN_PASSWORD, PLAN2API_KEY, VAPID_* keys

npm run dev                   # tsx server/server.ts -> http://localhost:3000
```

Production build:

```bash
npm run build                 # next build + esbuild bundle -> dist-server/server.mjs
npm start                     # production server: UI + REST + /ws + simulator + pollers on :3000
```

On boot the server applies the schema, seeds the demo match + accounts, then starts the WS hub, simulator loop, Cricbuzz live poller and news poller. Logs: `[live] Cricbuzz poller started`, `[news] poller started`, `[server] Krikbuzz Live ready`.

### Environment variables (see `.env.example`)

| Group | Variables | Notes |
|---|---|---|
| Runtime | `NODE_ENV`, `PORT`, `PUBLIC_URL`, `WEB_CONCURRENCY` | `WEB_CONCURRENCY=2` runs two workers sharing Redis + Postgres |
| Data | `DATABASE_URL`, `DATABASE_SSL`, `REDIS_URL` | Supabase pooled URL + SSL for production; empty Redis = in-process fallback (dev/tests only) |
| Auth | `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`, `SEED_FAN_EMAIL`, `SEED_FAN_PASSWORD`, `SEED_FAN_NAME` | Change admin password + JWT secret for any public deployment |
| AI | `LLM_MODE`, `PLAN2API_KEY`, `PLAN2API_BASE_URL`, `PLAN2API_MODEL`, `PLAN2API_REASONING_EFFORT`, `PLAN2API_MAX_CONCURRENCY` | `LLM_MODE=mock` = templates only; `plan2api` + key = live gateway; defaults: `https://api.plan2api.com/v1`, `gemini/gemini-4-hydrogen-xhigh`, `low`, `3` |
| Demo pace | `SIM_TARGET_MS` | default `45000` (clamped 500..60000); set `2000` for the strict <= 3 s cadence |
| Live scores | `LIVE_POLL_MS` (2500), `LIVE_CACHE_FRESH_MS` (1800), `LIVE_CACHE_STALE_MS` (6 h), `UPSTREAM_TIMEOUT_MS` (8000), `LIVE_DISABLED` | Poller + cache knobs |
| News | `NEWS_POLL_MS` (600000), `NEWS_AI_PER_CYCLE` (6), `NEWS_DISABLED` | Ingest + AI batch knobs |
| Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Generate with `npx web-push generate-vapid-keys` |

Never commit `.env` (git-ignored); only `.env.example` and `deploy/env.production.example` (placeholders) are tracked.

---

## 6. Test logins

Seeded from `.env` (defaults match `.env.example`):

| Role | Email | Password | Can do |
|---|---|---|---|
| **Admin** | `admin@krikbuzz.test` | `Admin@12345` | Everything a fan can, plus the Admin badge and `POST /api/matches/:id/simulate` (`403` for fan tokens) |
| **Fan** | `fan@krikbuzz.test` | `Fan@12345` | Predict, chat, ask, watch the live feed |

Signup always creates a `fan` account (`role` is never read from request bodies). **Change `ADMIN_PASSWORD` and `JWT_SECRET` before exposing the app publicly.**

---

## 7. Scripts, tests and verification

| Command | What it does |
|---|---|
| `npm run dev` | Dev server (`tsx server/server.ts`) with HMR |
| `npm run build` / `npm start` | Production build + run |
| `npm test` | Vitest suite (needs Docker Postgres on 5433; uses `krikbuzz_test`) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run verify:live` | 44 black-box contract checks against a running server (`BASE_URL=https://...` to target a deployment). Auto-adapts to the reported cadence (`health.simTargetMs`): on slow pace it pumps admin balls instead of waiting 45 s each |
| `npm run loadtest` | Raw WS load test (`LOAD_CLIENTS=50`, `LOAD_DURATION_S=15`); also pumps admin balls on slow cadence so fan-out is measured |
| `npm run smoke:llm` | Direct provider smoke test (only when AI is enabled and a key exists) |
| `npm run db:migrate` / `db:seed` | Manual schema / seed (also run at boot) |
| `npx tsx scripts/probe-feeds.ts` | Prints parsed Cricbuzz live/detail/news payloads straight from upstream (useful when refreshing parser fixtures) |

### Latest local results (26 Dec 2026, latest hardened build, `LLM_MODE=mock`)

| Check | Result |
|---|---|
| `npm run typecheck` | clean (exit 0) |
| `npm run build` | Next.js 16.5.3 (incl. `ƒ /api/live/stream`) + `dist-server/server.mjs` (`140.9 kb`) |
| `npm test` | **167 / 167 passed** in 9 files (~62 s): api 20, cricbuzz 19, domain 24, hardening 9, live-cache 9, llm 61, news-desk 9, push 7, ws 9 |
| `npm run verify:live` (`SIM_TARGET_MS=2000`, isolated `:3097`) | **44 / 44 passed**, 0 failed (natural 2 s cadence, no admin pumping needed) |
| `npm run loadtest` (`SIM_TARGET_MS=2000`, isolated `:3097`) | **50 / 50 clients**, **350 ball deliveries** (7 natural balls x 50), 0 duplicates, 0 gaps, latency avg 9.9 ms / p50 6 ms / p95 33 ms / max 44 ms |
| `docker build -t krikbuzz-live:test .` | exit 0 (0 vulnerabilities in `npm ci` & `npm prune --omit=dev`, `--chown=nextjs:nodejs` layers) |
| Docker smoke container (`USER nextjs`, `:3099`) | `/api/health` 200 (`simTargetMs: 2000`), `/api/metrics` 200 (`db`, `redis: ready`, `ws`), `/api/live/stream` 200 (`text/event-stream`, immediate `event: live` snapshot) |
| Live AI smoke test (`LLM_MODE=plan2api npm run smoke:llm`) | Auth & grounding OK: **2 / 6** passed inside strict 7-10 s deadlines (summary 6.0 s `grounded: true`, Ask out-of-scope 5.7 s `unsupported`); 4 / 6 aborted at gateway timeout -> clean fallback. `.env` kept paused on `mock`. |
| Earlier browser QA (desktop 1440x900 + mobile 390x844) | `/`, `/match/demo`, `/match/cb-167520`: zero console errors, zero horizontal overflow; SW/offline/voice/push-bell all pass |

Details, per-check logs and reproduction steps: [`docs/TEST_RESULTS.md`](./docs/TEST_RESULTS.md).

---

## 8. Trade-offs and known limitations

- **Demo cadence vs contract.** The brief asks for at least one ball every <= 3 s; the default is deliberately calmer (`SIM_TARGET_MS=45000`, ~4.5 min/over) so a fan can read commentary and place an over prediction without rushing. The simulator still ticks continuously and loops cycles forever. Set `SIM_TARGET_MS=2000` (single env knob) for the strict cadence; tests force 2000; `verify:live` and `loadtest` adapt automatically via `GET /api/health.simTargetMs`.
- **AI is paused right now.** `.env` has `LLM_MODE=mock`, so all AI surfaces (commentary, summaries, Ask, moderation layer 2, news analysis) use the deterministic grounded fallbacks; the news desk shows `fallback` articles until Plan2API is re-enabled and a news cycle runs. The Plan2API path was verified live earlier on 26 Dec (see test results); switching back is one env change + restart.
- **Cricbuzz is scraped HTML/flight JSON, not a contracted API.** Parsers are covered by fixture tests, section fallbacks are defensive, and stale/snapshot serving keeps the UI up, but upstream markup changes can degrade detail pages until fixtures are refreshed. Detail pages refresh every 10 s and only while visible.
- **AI news categorisation depends on the provider.** Without a live model, categories come from keyword rules, which is why some categories legitimately have 0 stories right now.
- **Push delivery needs a real (non-incognito) browser + HTTPS** with VAPID keys. Server logic is unit-tested and the subscribe endpoint returns 201; headless QA verified graceful failure handling. End-to-end delivery is a deploy-time check.
- **Live deployment:** https://krikbuzz-aqtn.onrender.com (Render free Docker service + Supabase Postgres). Render's free tier sleeps after 15 min without inbound HTTP traffic (add a 10-min `/api/health` uptime ping to keep it warm) and shares CPU (~0.1 vCPU), so high-concurrency bursts show higher tail latency than the localhost/VPS numbers. Oracle Cloud + Caddy compose artifacts remain ready in `deploy/`.
- **Localhost load numbers** prove correctness of the fan-out path, not 100k-user capacity. Scaling notes are in `ARCHITECTURE.md`.
- **Retention:** balls are trimmed to the last 2 cycles, chat to the last 200 messages per match, news/live snapshots are capped; this is a live product, not an archive.

---

## 9. Deployment

Artifacts ready in the repo:

- `Dockerfile` - multi-stage Node 22 image running `dist-server/server.mjs` with a `/api/health` healthcheck.
- `deploy/docker-compose.prod.yml` - Caddy (auto HTTPS) + app (`WEB_CONCURRENCY=2`) + private Redis; Postgres is external (Supabase pooled URL).
- `deploy/Caddyfile` - reverse proxy for UI + API + WebSocket, security headers, no-store on `/sw.js`.
- `deploy/env.production.example` - all production env vars with placeholders.
- `deploy/oracle-setup.md` - step-by-step Oracle Cloud Always Free ARM VM + Supabase + domain setup.
- `.github/workflows/ci.yml` - typecheck, tests (Postgres service, mock LLM), build on push/PR.

Steps in short: create Supabase Postgres -> create Oracle Always Free ARM VM with Docker -> open ports 80/443 -> point domain DNS at the VM -> copy repo + `deploy/.env` -> `docker compose -f docker-compose.prod.yml up -d --build` -> set `BASE_URL=https://<domain> npm run verify:live` and `npm run loadtest` -> fill the live link above -> install the PWA / enable push / try voice from a real browser over HTTPS.

---

## 10. Planning - what comes next

### Phase 0 - before submission (operator actions)

| # | Item | Why | Owner |
|---|---|---|---|
| 0.1 | **Rotate the Plan2API key** and re-enable AI (`LLM_MODE=plan2api`, restart) | Key was exposed during setup; AI was paused at operator request. Re-enabling lets the news desk mark articles `ai` and exercises commentary/summaries/Ask/moderation live | Operator |
| 0.2 | Run one live news cycle + `npm run smoke:llm` + one cycle of demo play | Confirm `ai_status='ai'`, grounded outputs and fallback counts on `/api/metrics` | Operator |
| 0.3 | **Deploy** to Oracle Cloud + Supabase + domain per `deploy/oracle-setup.md`; fill the live link | Live deployment is mandatory and currently the only missing deliverable | Operator |
| 0.4 | On the HTTPS URL: `BASE_URL=https://... npm run verify:live`, `npm run loadtest`, Lighthouse/PWA install, push on a real browser, voice Ask, mobile pass | Deploy-time acceptance checks | Operator + assistant |
| 0.5 | **Decide production cadence:** keep `SIM_TARGET_MS=45000` (calm demo) or set `2000` (strict <= 3 s contract). Optional compromise: `SIM_TARGET_MS=8000`-`15000` | Make the tradeoff explicit in the submission note | Operator |
| 0.6 | Final secret scan, commit, push, submission checklist | Nothing sensitive in the public repo | Assistant + operator |

### Phase 1 - next product iteration (after submission)

1. **Real matches become interactive.** Normalise Cricbuzz matches into the same match adapter used by `demo` so predictions, leaderboard, chat and grounded Ask work on real fixtures; scores arrive from the poller instead of the simulator.
2. **Push live scores over WebSocket/SSE.** Replace the 8-10 s client polling on `/` and `/match/[id]` with server-pushed updates when `change_seq` advances; keep polling as fallback.
3. **News desk upgrades.** Cross-source dedupe (canonical URLs + title similarity), full article pages, live "new story" badge over WS, scheduled AI re-analysis of backlog, tag/team pages, more sources (RSS + official feeds).
4. **Match centre breadth.** Series pages, player pages, rankings, search, points tables; recent-overs strip on real match pages.
5. **AI cost/latency controls.** Redis-backed semantic cache for summaries/news, Ask rate limit, per-feature budgets, provider fallback chain, prompt/version registry.

### Phase 2 - scale and hardening

1. **Realtime scale.** Dedicated WS gateway tier with Redis Streams (or NATS), backpressure/slow-consumer policies per room, connection draining on deploy; target 100k concurrent fans per live match.
2. **Data scale.** Read replicas / PgBouncer for Supabase, Redis cache for live list/detail across workers, CDN in front of static + ISR pages, archive tables for completed matches and news.
3. **Observability & quality.** Structured logs, Prometheus metrics (expand `/api/metrics`), uptime checks, Sentry, Playwright E2E in CI, contract tests against recorded Cricbuzz fixtures + live canary.
4. **Trust & safety.** Report/block users, admin moderation console, abuse analytics, Ask rate limits per IP/user.

### Explicitly out of scope for this round

- Betting/odds, fantasy leagues, payments, multi-language UI, native mobile apps, user-uploaded media.

---

## 11. AI usage log

Runtime AI and development-time AI assistance are documented in [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md). Short version: the product uses Plan2API (OpenAI-compatible gateway for `gemini/gemini-4-hydrogen-xhigh`) behind strict grounding validators with deterministic fallbacks, currently paused (`LLM_MODE=mock`); the project was built with OpenCode (DeepSeek V4.1 Flash) as a pair-programming assistant under human direction and review, and no secrets were ever shared with AI tools or committed.
