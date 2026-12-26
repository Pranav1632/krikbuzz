# Walkthrough - Krikbuzz demo script

A 6-8 minute tour of everything built, in the order a reviewer would naturally click through it.
For architecture, API and environment reference see [`../README.md`](../README.md) and
[`../ARCHITECTURE.md`](../ARCHITECTURE.md). For measured results see [`TEST_RESULTS.md`](./TEST_RESULTS.md).

> **Before you start:** the local server runs in **mock AI mode** (`LLM_MODE=mock`) right now - every AI
> surface answers from deterministic grounded fallbacks. If you want the live-model pass, set
> `LLM_MODE=plan2api` with a valid key in `.env` and restart (see README section 5).
> The demo match uses `SIM_TARGET_MS=45000` by default (one ball roughly every 45 s); set `2000` for
> the strict "one ball every <= 3 s" pace.

---

## 0. Start locally (one-time setup)

```powershell
git clone https://github.com/Pranav1632/krikbuzz.git
cd krikbuzz
npm install
docker compose up -d                 # Postgres on 5433, Redis on 6379
Copy-Item .env.example .env          # fill JWT_SECRET (>= 32 chars), optional keys
npm run dev                          # http://localhost:3000 (or: npm run build; npm start)
```

Wait for the boot log lines:

```
[live] Cricbuzz poller started · every 2500 ms · cache fresh 1800 ms
[news] poller started · every 600 s · AI up to 6 per cycle
[server] Krikbuzz Live ready · ... · http://0.0.0.0:3000
```

Test accounts (defaults from `.env.example` - change them for any real deployment):

| Role | Email | Password |
|---|---|---|
| Fan | `fan@krikbuzz.test` | `Fan@12345` |
| Admin | `admin@krikbuzz.test` | `Admin@12345` |

---

## 1. The portal home - `/` (about 90 seconds)

Open `http://localhost:3000/`.

What to point out, top to bottom:

1. **White editorial design.** Sticky white header with the red K mark; a slim "Live desk" masthead strip
   showing matches in play and stories on the desk; two-column layout with live scores and news in the main
   column, demo Match Centre card + feature list in the sidebar. No dark mode, gradients or glass effects -
   cards are white with `#e2e8f0` borders, ink `#0f172a`, one brand red `#d81f26`.
2. **Live Scores** (`#live-scores`): real Cricbuzz fixtures. Tabs **All / Live / Upcoming / Completed**;
   each row shows series, teams with scores, status line, venue and start time in IST. Click **"Refresh live
   scores"** - the timestamp updates and the request goes through the backend cache
   (`GET /api/live/matches`, `meta.cache` fresh/stale/snapshot).
3. **Cricket News** (`#news`): a lead story with image + summary + category chip, then a list of stories with
   thumbnails. Click a category chip (e.g. **International**, **Women**) - the list reloads from
   `GET /api/news?category=...` and the chip counts come from `GET /api/news/categories`.
   Right now each card is labelled **Desk brief** (`fallback`): the news desk ran without the AI model because
   AI is paused. Once the model is enabled and the next cycle runs, those become **AI summary** (`ai_status='ai'`).
4. **Sidebar:** the **Demo Match Centre** card shows the live demo score with a link into `/match/demo`;
   below it the "Inside the Match Centre" list summarises the demo features.
5. **Mobile:** narrow the window to ~390 px - everything stacks in one column with no horizontal scroll, and
   the header collapses to Scores / News / Live.

Optional proof in the terminal:

```powershell
Invoke-RestMethod http://localhost:3000/api/health
# status ok, simTargetMs 45000 (or 2000), live true, news true

Invoke-RestMethod http://localhost:3000/api/live/matches | Select-Object -ExpandProperty meta
# cache fresh|stale, stats {hits, misses, coalesced, errors, upstreamCalls, ...}, byGroup counts

Invoke-RestMethod "http://localhost:3000/api/news?limit=3"
# articles from Postgres with summary, category, tags, aiStatus

Invoke-RestMethod http://localhost:3000/api/metrics
# live + news health: cache stats, breaker state, poll timestamps, ai/fallback/pending counts
```

---

## 2. A real match page - click any live score (about 45 seconds)

From the Live Scores list click a match (or open `/match/cb-167520` while it is live upstream; ids are
`cb-<cricbuzzId>`).

- Header: series, match description, state/result, venue and toss.
- **Mini-score**: score, overs, run rate, at the crease, bowler, last wicket, recent overs. In a first innings
  there is **no chase equation** - `target`, `runsNeeded` and `requiredRunRate` stay null until a target exists
  (regression fixed and covered by a unit test).
- **Scorecard** tab: both innings tables (batting: runs, balls, 4s, 6s, strike rate; bowling: overs, maidens,
  runs, wickets, economy), yet-to-bat list.
- **Commentary** tab: ball-by-ball entries with over separators, wicket/boundary styling.
- **"Refresh match"** re-fetches `GET /api/live/matches/cb-167520`; the page also re-polls every 10 s while the
  tab is visible. If the upstream is slow or down the cache serves a stale value and the UI labels it
  ("cached score - refreshing in the background" / "last saved snapshot") instead of erroring.
- Test and other long-format games hide the balls-remaining equation (no fixed over cap).

---

## 3. The interactive Match Centre - `/match/demo` (about 3 minutes)

Open `/match/demo` (or click the sidebar card / header **Match Centre** button).

### 3.1 Watch the ball-by-ball feed

- The **Live scoreboard** is server-rendered from Postgres on first paint, then updated over the raw
  WebSocket `/ws?matchId=demo&since=<lastSeq>`.
- Header pills: WS connection state (Live / Reconnecting), connected viewers, ping RTT, **Install app** (when
  the browser fires `beforeinstallprompt`), push bell, and **Simulate ball** for admins.
- Each new ball appears in **Live ball-by-ball feed** with grounded commentary (fallback or AI tag), runs,
  over.ball, and styling for fours, sixes and wickets.
- Watch for the **prediction window** banner: predictions open for the *next* over mid-over and lock as soon
  as the over's first ball is committed.

### 3.2 Sign in and predict

1. Click **Sign in** in the header -> modal -> use the fan account (or sign up a new one). Signup always
   creates a `fan`; roles are enforced server-side.
2. In **Predict the next over**, pick **0-5**, **6-10** or **11+** and submit. A second attempt for the same
   over returns `409 ALREADY_PREDICTED` (the UI shows "Prediction locked" once placed).
3. When the over completes, the result banner shows the actual over runs, your pick, and points:
   exact bucket **10**, adjacent bucket **3**, otherwise **0**.
4. **Fan leaderboard** updates live (points -> exact hits -> scored overs -> name). Signed-in users see their
   own row highlighted ("You").

### 3.3 Chat, moderation and rate limit

1. In **Live fan chat**, send a message like `What an over!` - it appears for every connected client in real
   time.
2. Send something abusive (e.g. `you are an idiot`) -> input is rejected with `422 MESSAGE_BLOCKED` and a
   friendly note; ordinary cricket banter passes.
3. Send 6 messages quickly -> the 6th returns `429 RATE_LIMITED` with `Retry-After`; the UI shows the wait time
   (5 messages per 10 seconds per fan per match, Redis sliding window with Lua).

### 3.4 Ask the match (grounded + voice)

1. In **Ask the match**, click a suggestion such as **"What's the current score?"** or type
   `How many runs in over 3?` and press Ask. The answer is composed only from stored match facts
   (score, overs, run rate, at the crease, top scorer, target, leaderboard, recent balls).
2. Ask something off-topic, e.g. `Who will win the election?` -> canonical refusal ("I can only answer from
   the stored data for this match...").
3. **Voice:** click the mic button (**Ask by voice**) and allow microphone access; the transcript fills the
   input and submits. In a headless/denied browser it shows an inline explanation instead of failing silently.
4. **Read-aloud:** click **Read answers aloud** (or the speaker icon on an answer). Works in browsers with
   `speechSynthesis`; the toggle reflects `aria-pressed`.

### 3.5 Innings summaries (G2)

Wait for an innings to end (or have an admin pump balls - see 3.6). An **"Innings summary ready"** card appears
under **Innings summaries** with the summary line and exactly three highlight bullets; source is labelled
`ai` or `fallback`. The latest also survives a reload (`GET /api/matches/demo/summaries`).

### 3.6 Admin: pump balls without waiting

1. Sign out, then sign in with the **admin** account (`admin@krikbuzz.test` / `Admin@12345`). The header shows
   an **Admin** badge and the **Simulate ball** button.
2. Click **Simulate ball** (calls `POST /api/matches/demo/simulate {count:1}`) - the ball is committed in a
   transaction, broadcast on the WS, commentary runs asynchronously, and predictions/leaderboard update.
3. A fan token calling the same endpoint gets `403 FORBIDDEN` (server-side `withAdmin`).

At the slow default cadence this is the convenient way to demo a whole over in seconds; set
`SIM_TARGET_MS=2000` to watch the simulator bowl by itself.

### 3.7 Reconnect replay

- Turn Wi-Fi off for ~10 s, or in DevTools go offline then online, or simply reload the page while balls are
  being bowled (the WS reconnects with `since=<highest seq>`).
- Any balls committed while disconnected are replayed in strictly ascending order before live frames resume;
  duplicates are dropped. The connection pill goes Reconnecting -> Live.

---

## 4. Bonus: installable PWA, offline scorecard, pushes (about 90 seconds)

Use a normal Chrome window over `http://localhost` (or HTTPS in production).

1. **Install:** the header shows **Install app** when the browser offers it (`Install Krikbuzz as an app`);
   `manifest.webmanifest` declares standalone display, white theme and 192/512/maskable icons.
2. **Offline:** while on `/match/demo`, let a ball arrive so the snapshot mirrors into
   `localStorage` (`krikbuzz.snapshot.v1.demo`). Then set the network to **Offline** in DevTools and reload.
   The service worker serves the cached shell; the page renders the last saved scorecard and feed with the
   banner **"Offline - showing last saved scorecard (ball #..., saved ...) - restored from this device.
   Actions are read-only until you reconnect."** Prediction, chat and Ask are disabled/annotated.
   Go back online -> the banner clears and the WS reconnects with `since=lastSeq`.
3. **Push:** sign in and click the bell (**Enable wicket alerts**). With VAPID keys configured
   (`npx web-push generate-vapid-keys`) and a normal (non-incognito) browser, the browser asks for permission
   and `POST /api/push/subscribe` stores the subscription (201). A wicket ball then sends a push through the
   service worker; clicking the notification focuses/opens `/match/demo`. In incognito or when push is
   blocked, a toast explains that this window cannot register for push. On localhost Chrome may accept the
   subscription without a real push service; end-to-end delivery is a deploy-time check over HTTPS.

---

## 5. Two-instance cluster (optional, G1)

```powershell
$env:WEB_CONCURRENCY="2"; npm start
```

The primary forks two workers (round-robin accept). Each worker has its own Next.js server and WS hub;
ball events fan out across workers through Redis pub/sub (`krikbuzz:events`), only the Redis lease holder runs
the simulator loop, and chat rate limits are shared in Redis. Run `npm run verify:live` and
`npm run loadtest` against it to see the same behaviour with clients split across workers.

---

## 6. Automated checks (what to run in the terminal)

| Command | Expected |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npm test` | 8 files, 157 tests passed (~50 s; needs Postgres on 5433) |
| `$env:BASE_URL="http://localhost:3000"; npm run verify:live` | 44 passed, 0 failed (auto-adapts to cadence with admin pumping) |
| `$env:BASE_URL="http://localhost:3000"; npm run loadtest` | 50/50 clients, 0 duplicates, 0 gaps, single-digit-ms p95 locally |
| `npx tsx scripts/probe-feeds.ts` | prints the parsed Cricbuzz live/detail/news payloads for debugging |

Latest outputs and evidence: [`TEST_RESULTS.md`](./TEST_RESULTS.md).

---

## 7. What is deliberately not in this round

- **Live deployment URL** - artifacts are ready (`Dockerfile`, `deploy/`), and the runbook is
  [`deploy/oracle-setup.md`](../deploy/oracle-setup.md); the operator needs to run it with their Oracle Cloud
  + Supabase + domain accounts. See README section 9 and the roadmap in section 10.
- **AI model output right now** - paused with `LLM_MODE=mock` at the operator's request. The news cards show
  *Desk brief* (`fallback`) until the model is re-enabled and a cycle runs.
- **Interactive features on real upstream matches** - predictions, chat and Ask currently live on the demo
  match; the plan to bring the real match feed into the same adapter is roadmap Phase 1 in README section 10.
