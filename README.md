# Krikbuzz Live

Real-time, mobile-first cricket match centre: a ball-by-ball live feed with reconnect replay, over-by-over fan predictions with a live leaderboard, moderated live chat, and a grounded cricket AI (per-ball commentary, "Ask the match", and innings summaries).

Built for **AccioJob India AI Open — Full Stack Developer (Build)**.

- **Live link:** _deployment pending — this line will be updated with the public URL before submission._
- **Architecture:** see [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the system diagram, data model, realtime protocol, AI guardrails and trade-offs.

---

## Feature status

| # | Requirement | Status | Where |
|---|---|---|---|
| M1 | Auth & roles — signup/login (`Bearer` JWT), fan vs admin enforced server-side | **Done** | `app/api/auth/*`, `server/auth.ts` |
| M2 | Live ball-by-ball — raw WS `/ws`, REST `/balls?since=`, always-on simulator for match `demo` with ≥ 1 ball every 3 s, loops forever | **Done** | `server/ws/hub.ts`, `server/services/simulatorLoop.ts` |
| M3 | Realtime + reconnect replay — `since` cursor, strictly-ascending replay before live, dedupe, no gaps | **Done** | `server/ws/hub.ts`, `hooks/useMatchStream.ts` |
| M4 | Predictions & leaderboard — buckets `0-5` / `6-10` / `11+`, 10 / 3 / 0 pts, locked at over start, one pick per fan per over, live leaderboard | **Done** | `server/services/predictionService.ts`, `components/PredictionPanel.tsx`, `components/Leaderboard.tsx` |
| M5 | Chat — realtime broadcast, 5 msgs / 10 s rate limit (`429` + `Retry-After`), AI moderation (`422`) that allows ordinary banter | **Done** | `server/services/chatService.ts`, `rateLimit.ts`, `moderation.ts` |
| M6 | Grounded AI — per-ball commentary (async, never blocks feed, deterministic fallback) + grounded "Ask" that refuses unsupported questions | **Done** | `server/services/commentary.ts`, `askService.ts`, `server/llm/*` |
| M7 | Product quality — mobile-first responsive UI, loading / empty / error states, keyboard & ARIA support, live presence + latency badge | **Done** | `components/*`, `app/loading.tsx`, `app/error.tsx` |
| G1 | WebSocket hub scaled across **2 instances** with Redis pub/sub | **Done** | `server/bus.ts`, `server/server.ts` (`WEB_CONCURRENCY=2`), simulator leader lease in `server/services/simulatorLoop.ts` |
| G2 | AI innings summary + **3 highlights** when an innings ends | **Done** | `server/services/summaryService.ts`, `components/Summaries.tsx` |
| Bonus | Push notifications for wickets, PWA offline scorecard, voice Ask | **Not implemented** | `push_subscriptions` table exists but is unused; no service worker, push or voice code is shipped |

**AI runtime mode.** Both modes keep identical API contracts and grounded outputs:

- `LLM_MODE=mock` (default, and what every test/verification run below used): deterministic grounded templates generate commentary, summaries, Ask answers and moderation layer 1 — no network calls.
- `LLM_MODE=gemini` + `GEMINI_API_KEY`: Gemini 4 Hydrogen (`gemini-4-hydrogen` via `@google/genai`) is used for commentary, summaries, moderation layer 2 and Ask intent routing. Every model output passes the same grounding validators and silently falls back to the deterministic templates on timeout, invalid JSON or an ungrounded answer. The Gemini code path is compiled and type-checked but was **not** exercised live in this environment because no API key was stored in the repository — add your key to `.env` to enable it.

---

## Tech stack

| Layer | Choice |
|---|---|
| UI | Next.js 16.5 (App Router, React 19, TypeScript 7), Tailwind CSS v4, `lucide-react` |
| API | Next.js Route Handlers (REST) + custom Node HTTP server (`server/server.ts`) |
| Realtime | raw `ws` WebSocket server on `/ws` (same HTTP server as Next), Redis pub/sub fan-out |
| Data | PostgreSQL 16 (raw SQL via `pg`), Redis 7 (`ioredis`) |
| Validation / auth | Zod v4, `jose` (JWT HS256, 7-day expiry), `bcryptjs` |
| AI | `@google/genai` (Gemini 4 Hydrogen) with deterministic fallback provider |
| Tooling | Vitest 5 (`npm test`), `tsx` (dev server + scripts), esbuild (single-file server bundle) |

---

## Quick start

**Prerequisites:** Node.js 20+ (developed on 22.13), npm, and Docker Desktop (or your own Postgres 16 + Redis 7).

```bash
git clone https://github.com/Pranav1632/krikbuzz.git
cd krikbuzz
npm install

# 1. Start Postgres (host port 5433) + Redis (6379)
docker compose up -d

# 2. Configure environment
cp .env.example .env
#    then set JWT_SECRET (>= 32 chars), e.g.:
#    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

# 3. Run (applies the schema and seeds the demo match + accounts on boot)
npm run dev          # http://localhost:3000
```

Production build:

```bash
npm run build        # next build + esbuild bundle -> dist-server/server.mjs
npm start            # NODE_ENV=production, serves UI + REST + /ws + simulator on :3000
```

- **No separate migration/seed step is needed.** `server/server.ts` applies `server/schema.ts` (idempotent `CREATE ... IF NOT EXISTS`) and seeds the `demo` match and accounts on every boot. `npm run db:migrate` / `npm run db:seed` exist for manual use.
- **Ports:** app `3000`; Postgres host `5433` → container `5432` (avoids clashing with a native Postgres on 5432); Redis `6379`. Override via `PORT` / `DATABASE_URL` / `REDIS_URL`.
- **Multi-instance mode (G1):** set `WEB_CONCURRENCY=2` before `npm start` / `npm run dev`. Two worker processes share Postgres and coordinate through Redis (event bus + simulator leader lease + chat rate limits). See [`ARCHITECTURE.md`](./ARCHITECTURE.md).
- **Enable Gemini:** in `.env` set `LLM_MODE=gemini`, `GEMINI_API_KEY=<key>`, `GEMINI_MODEL=gemini-4-hydrogen`, `GEMINI_THINKING_LEVEL=low`.

### Environment variables (`.env.example`)

| Variable | Purpose |
|---|---|
| `PORT`, `PUBLIC_URL` | HTTP port and public origin used in logs/docs |
| `WEB_CONCURRENCY` | App workers: `1` = single process, `2` = two Next.js + WS hub instances sharing Redis |
| `DATABASE_URL`, `DATABASE_SSL` | Postgres connection (local Docker default shown; use your managed Postgres URL with SSL for hosting) |
| `REDIS_URL` | Redis connection for pub/sub, chat rate limit, simulator lease (empty = in-process fallbacks, dev/tests only) |
| `JWT_SECRET` | HS256 signing secret, minimum 32 characters — **change for any deployment** |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Seeded admin account |
| `SEED_FAN_EMAIL`, `SEED_FAN_PASSWORD`, `SEED_FAN_NAME` | Seeded demo fan account |
| `LLM_MODE`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_THINKING_LEVEL` | AI provider selection (mock templates vs Gemini 4 Hydrogen) |
| `SIM_TARGET_MS` | Simulator pacing in ms (default 2000, clamped so consecutive balls are always < 3 s apart) |
| `VAPID_*` | Reserved for the (not implemented) web-push bonus |

Never commit `.env` — it is git-ignored; only `.env.example` is tracked.

---

## Test logins

Seeded from `.env` (defaults below match `.env.example`):

| Role | Email | Password | Can do |
|---|---|---|---|
| **Admin** | `admin@krikbuzz.test` | `Admin@12345` | Everything a fan can, plus the Admin badge and `POST /api/matches/:id/simulate` (fan tokens get `403 FORBIDDEN`) |
| **Fan** | `fan@krikbuzz.test` | `Fan@12345` | Predict, chat, ask, watch the live feed |

Signing up through the UI or `POST /api/auth/signup` always creates a `fan` account — the `role` field is never read from request bodies, so self-promotion to admin is impossible. **Change `ADMIN_PASSWORD` and `JWT_SECRET` on any public deployment.**

---

## API contract

All REST responses are JSON with `Cache-Control: no-store`. Authenticated routes expect `Authorization: Bearer <token>`. Errors share the shape `{ "error": "<CODE>", "message": "<human readable>", "details"?: ... }`.

| Method & path | Auth | Input | Success | Errors |
|---|---|---|---|---|
| `GET /api/health` | – | – | `200 {status:"ok"}` | – |
| `POST /api/auth/signup` | – | `{email, password, name}` | `201 {token, user}` (role `fan`) | `400`, `409 EMAIL_EXISTS` |
| `POST /api/auth/login` | – | `{email, password}` | `200 {token, user}` | `400`, `401 INVALID_CREDENTIALS` |
| `GET /api/auth/me` | Bearer | – | `200 {user}` | `401` |
| `GET /api/matches` | – | – | `200 {matches:[MatchSummary]}` (includes live score + open prediction window) | – |
| `GET /api/matches/:id` | – | – | `200 {match}` with summary, `recentBalls`, `summaries`, prediction window | `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/balls` | – | `?since=<seq>&limit=<1..1000>` | `200 {balls:[WireBall]}` strictly `seq > since`, ascending | `400 VALIDATION_ERROR`, `404` |
| `WS /ws` | – | `?matchId=<id>&since=<seq>` | see protocol below | close `4400` bad params, `4404` unknown match, `1013` slow consumer |
| `POST /api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` — `bucket ∈ "0-5" \| "6-10" \| "11+"`, `over` is 0-based | `201 {prediction}` | `400`, `401`, `404`, `409 PREDICTION_LOCKED`, `409 ALREADY_PREDICTED` |
| `GET /api/matches/:id/leaderboard` | optional Bearer | – | `200 {leaderboard:[...], me?}` | `404` |
| `POST /api/matches/:id/chat` | Bearer | `{text}` (1–300 chars) | `201 {message}` | `400`, `401`, `404`, `422 MESSAGE_BLOCKED`, `429 RATE_LIMITED` + `Retry-After` |
| `POST /api/matches/:id/ask` | – | `{question}` | `200 {answer}` | `400`, `404` |
| `POST /api/matches/:id/simulate` | **Admin** Bearer | optional `{count?: 1..20}` | `200 {ball}` (or `{ball, balls}` when `count > 1`) | `400`, `401`, `403 FORBIDDEN`, `404` |
| `GET /api/matches/:id/summaries` | – | – | `200 {summaries:[{cycle, innings, summary, highlights[3], source}]}` | `404` |

### WebSocket protocol — `GET /ws?matchId=<id>&since=<seq>`

- `since` absent → live-only from the current `last_seq`.
- `since=<n>` → server replays every retained ball with `seq > n` in ascending order **first**, then streams live events. `since=0` replays everything retained.
- Live events that arrive during replay are buffered and flushed afterwards; any ball with `seq <=` the last replayed ball is dropped, so a ball is never delivered twice or out of order.
- Clients may send `{"type":"ping","t":<any>}`; the server replies `{"type":"pong","t":<echoed>,"serverTime":<epoch ms>}`.

Server → client messages (all JSON, all carry `type`):

| `type` | Payload highlights |
|---|---|
| `hello` | `instance` (server worker id), `matchId`, `seq` (latest committed), `since` — always the first frame |
| `ball` | **Flat** wire ball at top level: `type:"ball", seq, cycle, innings, over, ballInOver, legalBallNo, runs, batRuns, extraRuns, extraType, isLegal, isWicket, wicketType, dismissed, batter, nonStriker, bowler, score{runs,wickets,overs,legalBalls,runRate}, commentary, commentarySource, createdAt, publishedAt` |
| `commentary` | `{seq, matchId, text, source}` — grounded line for a ball, emitted off the hot path (may arrive after the ball) |
| `prediction_window` | Next open window `{cycle, innings, over, open}` + chase context (`target`, `runsNeeded`, `ballsRemaining`, `requiredRate`, `striker`, `nonStriker`, `bowler`, `lastWicket`) |
| `prediction_result` | `{seq, cycle, innings, over, runs, bucket, results:[{userId, points, bucket}]}` when an over is scored |
| `leaderboard` | `{cycle, top:[{rank, userId, name, points, exact, near, scored}]}` after scoring |
| `chat` | `{message:{id, userId, name, text, createdAt}}` for accepted, moderated-clean chat |
| `innings_summary` | `{cycle, innings, summary, highlights[3], source}` when a summary job finishes |
| `cycle` | `{cycle}` when a 20-over innings pair completes and the demo resets for a fresh cycle |
| `presence` | `{total, rooms:[{matchId, clients}]}` every 2 s |

---

## Scripts, tests & verification

| Command | What it does |
|---|---|
| `npm run dev` | Production-less dev server (`tsx server/server.ts`) with HMR |
| `npm run build` | `next build` + bundles the custom server to `dist-server/server.mjs` |
| `npm start` | Runs the production bundle (`NODE_ENV=production`) |
| `npm test` | Vitest suite (needs the Docker Postgres on 5433; it creates/uses `krikbuzz_test`) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run verify:live` | 44 black-box contract checks against a running server (`BASE_URL=https://… npm run verify:live` to point elsewhere) |
| `npm run loadtest` | Raw WS load test (`LOAD_CLIENTS=50`, `LOAD_DURATION_S=15`, `BASE_URL=…`) |
| `npm run db:migrate` / `db:seed` | Manual schema apply / seed (also run automatically at boot) |

### Verification results (local production build, 26 Dec 2026)

- **`npm test`** — 4 files, **105 / 105 passing** (30 s): `domain.test.ts` 24 (rules engine, scoring, buckets, windows, cycles), `llm.test.ts` 53 (grounding guardrails, number extraction, fallback templates, moderation, provider selection), `api.test.ts` 19 (HTTP contract), `ws.test.ts` 9 (replay buffer, dedupe, close codes, fan-out).
- **`npm run typecheck`** — clean.
- **`npm run verify:live`** — **44 / 44 checks passed** on the single-instance production server, and **44 / 44** on the 2-instance cluster (`WEB_CONCURRENCY=2`). It covers health, auth (signup/login/me/forged token), REST ball replay (`since`), raw WS hello/replay/live/ping/reconnect-without-duplicates/`4400`/`4404`, prediction `201`/`409 ALREADY_PREDICTED`/`409 PREDICTION_LOCKED`/`401`, leaderboard, chat realtime + `422` moderation + `429` with `Retry-After`, grounded Ask + canonical refusal, and `simulate` `401`/`403`/`200` with live WS broadcast.
- **Load test — 50 raw WS clients, 15 s, localhost:**

  | Server | Clients opened | Ball deliveries | Duplicates | Gaps / out-of-order | Latency avg / p50 / p95 / max |
  |---|---|---|---|---|---|
  | Single instance | 50 / 50, 0 errors | 350 | 0 | 0 | 3.7 ms / 3 ms / 8 ms / 15 ms |
  | `WEB_CONCURRENCY=2` | 50 / 50, 0 errors | 350 | 0 | 0 | 20.1 ms / 18 ms / 44 ms / 49 ms |

  These are localhost figures to prove the realtime path is sane — not a 100k-fan benchmark (scaling notes are in `ARCHITECTURE.md`).
- **G1 two-instance probe:** 12 WS clients were split 6 / 6 across both worker instances; all 12 received the same 4 balls committed during the 9 s window (`seq` 390–393, contiguous, no duplicates) — cross-instance fan-out via Redis pub/sub.
- **Browser QA (headless Chromium, 390×844 mobile viewport):** zero horizontal overflow, all six sections render (scoreboard, ball feed, predictions, leaderboard, chat, Ask), live score advances over WS without reload; sign-up through the modal works; prediction locks immediately per over; clean chat appears live, abusive chat shows the moderation alert (`422`), 6th message in 10 s shows the rate-limit alert (`429`); Ask returns a grounded score answer and the canonical refusal for an unsupported question. The only failed network requests in the console are the intentional `422` / `429` moderation and rate-limit checks.

---

## AI usage log

### Runtime AI (shipped product)

| Feature | Mode `mock` (default) | Mode `gemini` (`gemini-4-hydrogen`) | Guardrail on every output |
|---|---|---|---|
| Per-ball commentary | Deterministic template built only from the ball's fields | One short line (≤ 120 chars) generated from the ball's JSON, low thinking level, 6 s timeout | Rejected unless ≤ 140 chars, no URLs/markup/newlines, and **every numeric token appears in the ball payload**; otherwise template fallback. Runs in a bounded async queue (concurrency 2, depth 20) so it can never block the feed |
| Innings summary + 3 highlights (G2) | Deterministic summary + 3 highlights from innings facts | JSON `{summary, highlights[3]}` from the innings facts, 7 s timeout | Same number-grounding check against facts; must be exactly 3 highlights; otherwise template fallback |
| Chat moderation | Layer 1: normalised blocklist (hate, abuse, threats, sexual, spam/links/phones). Ordinary cricket banter passes | Layer 1 blocklist first; layer 2 asks Gemini to classify ambiguous messages (2 s timeout) | Any block → `422 MESSAGE_BLOCKED` with a neutral reason; model failure falls back to layer 1 only |
| "Ask the match" | Deterministic intent router over whitelisted intents (`current_score`, `run_rate`, `target`, `top_scorer`, `most_wickets`, `batter_stats`, `bowler_stats`, `recent_balls`, `over_runs`, `innings_summary`, `leaderboard_top`, `prediction_window`) | Gemini may route the question to one whitelisted intent with params; the answer itself is composed from stored match facts | Unknown intents / future predictions / other matches return the fixed canonical refusal; answers only state numbers present in the fetched facts |

### Development-time AI assistance

Built with an agentic coding assistant (OpenCode, DeepSeek V4.1 Flash model) as a pair-programming partner; the developer directed scope, made product calls, reviewed the code and owns the result. No secrets, API keys or user data were shared with AI tools (keys live only in the untracked `.env`).

| Date (2026) | Phase | AI assistance used for | Human review / decisions |
|---|---|---|---|
| 25 Dec | Requirements → design | Turning the brief into a feature checklist, schema and module layout; drafting the rules engine (extras, wickets, over/innings/cycle transitions, prediction windows) | Scope decisions: Postgres + Redis + custom Node WS server over serverless; prediction window rules; bonus features parked |
| 25 Dec | Backend | Services (ball writer, predictions, chat, moderation, Ask, summaries, retention), WS hub, simulator loop, Gemini provider + grounding validators | Locking model (`FOR UPDATE` / `FOR SHARE`), replay-buffer ordering, rate-limit semantics, refusal wording |
| 25–26 Dec | Frontend | Mobile-first components (scoreboard, ball feed, prediction panel, leaderboard, chat, Ask, auth modal), WS hook with reconnect, accessibility attributes | Visual/interaction review in headless Chromium at mobile and desktop widths |
| 26 Dec | Verification | 105 unit/integration tests, 44-check live contract script, WS load test, cluster probe; fixing the flakiness found (Redis boot race, prediction-window race in the verifier, latency clock skew) | Reviewed failures and agreed fixes; confirmed results above |
| 26 Dec | Docs | Drafting this README and `ARCHITECTURE.md` from the actual implementation | Final accuracy pass before submission |

---

## Known limitations (deliberate scope)

- **Bonus features not built:** push notifications, PWA offline scorecard and voice Ask are not implemented; the `push_subscriptions` table is only a placeholder. Only the core + G1 + G2 are claimed.
- **Gemini live calls not exercised in this environment** (no key present); everything runs and was verified with `LLM_MODE=mock`. Adding `GEMINI_API_KEY` switches the provider with the same contracts and guardrails.
- **Localhost load numbers** prove correctness and low latency on one machine; they are not a capacity claim (see scaling notes in `ARCHITECTURE.md`).
- **One seeded match (`demo`)** is driven by the always-on simulator; `simulate` works on any match row in the database.
- **No rate limit on Ask** beyond input validation; it is read-only and cheap in mock mode. Add a Redis token bucket before exposing a paid LLM key at scale.
- **No external cricket data feed / persistence of complete match archives:** ball storage is trimmed to the last 2 cycles and chat to the last 200 messages per match (`server/services/retention.ts`).
