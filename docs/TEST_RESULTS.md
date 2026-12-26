# Test results & verification evidence

All runs below were executed locally on **26 Dec 2026** against the working tree that produced the current code, on Windows (Node 22.13, Docker Postgres on host port 5433, Docker Redis on 6379).

**Runtime configuration during these runs:** production build (`npm run build` -> `npm start`), `LLM_MODE=mock` (AI calls paused by the operator), `SIM_TARGET_MS=45000` (calm demo cadence), live + news pollers enabled.

> Raw logs from the session were written to the machine's temp folder (`.../Temp/opencode/{test,verify-live,loadtest,smoke,live-ai-check,qa-bonus}.out`, `qa-shots/`). They are not committed; the relevant output is reproduced or summarised below. Re-run the commands in section 8 to regenerate everything.

---

## 1. Summary

| Check | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | exit 0, no errors |
| Production build | `npm run build` | Next.js 16.5.3 compiled + TypeScript OK + `dist-server/server.mjs` 127.4 kb |
| Unit + integration tests | `npm test` | **157 / 157 passed**, 8 files, ~50 s (JSON reporter run: 157 passed, 0 failed) |
| Black-box contract | `npm run verify:live` | **44 / 44 passed**, 0 failed (slow cadence: admin-pumped realtime checks) |
| WebSocket load test | `npm run loadtest` | 50 / 50 clients, 300 ball deliveries, 0 duplicates, 0 gaps, latency avg 2.2 ms / p95 8 ms |
| Live/news API probe | `node probe-portal.mjs` | all endpoints 200 with real Cricbuzz data; all pages 200 |
| Redesign browser QA | `node qa-redesign.mjs` | 8 screenshots, 0 console errors, 0 failed requests, 0 horizontal overflow |
| Bonus browser QA | `node qa-bonus-run.mjs` | PWA/SW, offline snapshot restore, voice Ask, push bell, reconnect all pass |
| Earlier live AI verification (before pause) | `npm run smoke:llm`, `live-ai-check.mjs`, `real-push.mjs` | Plan2API live calls succeeded; AI commentary 2/2; AI summaries; news analysis validated; push subscribe 201 |

---

## 2. Unit + integration tests (`npm test`)

Environment: `TEST_DATABASE_URL=postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz_test`, mock LLM, blank VAPID keys, `SIM_TARGET_MS=2000`, `LIVE_DISABLED=true`, `NEWS_DISABLED=true`.

```
 Test Files  8 passed (8)
      Tests  157 passed (157)
   Duration  49.75s
```

Per-file results (from the Vitest JSON reporter):

| File | Tests | What it covers |
|---|---|---|
| `tests/api.test.ts` | 19 | `GET /api/health` (status ok + runtime diagnostics `{live:false, news:false, simTargetMs:2000, time}`), auth signup/login/me + role safety, matches/simulate/balls REST, predictions + scoring + leaderboard, chat moderation + rate limit, grounded Ask (mock), innings summary job + summaries API |
| `tests/cricbuzz.test.ts` | 19 | flight decoding, `parseLiveMatches`, `stateGroupOf`, `parseMatchCentre` (incl. regression: no invented chase target in first innings when `target:null, remRunsToWin:0`), `parseScorecard`, news parsers (Cricbuzz + ESPN RSS) |
| `tests/domain.test.ts` | 24 | pure cricket rules engine (extras, wickets, strike rotation, innings/cycle transitions), prediction window, scoring buckets, seeded simulator |
| `tests/live-cache.test.ts` | 9 | `SingleFlightCache` (fresh/stale/SWR/coalescing/error handling), `CircuitBreaker` open/half-open/reset, eviction + seeding |
| `tests/llm.test.ts` | 61 | numeric grounding guardrail, number extraction/formatting, fallback commentary + summary templates, moderation layer-1 blocklist, provider selection + mock provider, `LlmProvider` contract, `Plan2ApiProvider` (JSON mode, retry without response_format, limiter, timeouts, validation) |
| `tests/news-desk.test.ts` | 9 | keyword categorisation fallback, `fallbackNewsAnalysis`, `validateNewsAnalysis`, news desk service (Postgres + mock provider): ingest dedupe, pending -> fallback/ai transitions, list/filter/categories |
| `tests/push.test.ts` | 7 | push public-key/subscribe/unsubscribe API with mocked web-push, wicket payload + delivery, expired endpoint pruning |
| `tests/ws.test.ts` | 9 | replay strictly after `since`, live-only without `since`, reconnect no duplicates, buffer during replay + dedupe + order, ping/pong, close 4400/4404, presence, prediction/leaderboard fan-out |

Note: `tests/api.test.ts` was updated in this session because `GET /api/health` now returns `{status, time, simTargetMs, live, news}` (previously `{status:"ok"}` only); the test asserts `status === 'ok'` plus `{live:false, news:false, simTargetMs:2000}` and a string `time`.

---

## 3. Contract verification (`BASE_URL=http://localhost:3000 npm run verify:live`)

```
Krikbuzz Live — contract verification against http://localhost:3000 (match: demo)

1) Health
  PASS  GET /api/health -> 200 {status:"ok"}
  cadence: 45000 ms/ball (slow pace: realtime checks pump admin balls)

2) Auth
  PASS  signup -> 201 {token, user} (role fan)
  PASS  duplicate signup -> 409 EMAIL_EXISTS
  PASS  login -> 200 {token, user}
  PASS  wrong password -> 401 INVALID_CREDENTIALS
  PASS  GET /auth/me (Bearer) -> 200 user
  PASS  GET /auth/me (no token) -> 401
  PASS  GET /auth/me (forged token) -> 401

3) Matches & REST ball replay
  PASS  GET /api/matches -> includes live demo match
  PASS  GET /balls?since=0 -> 200 {balls:[...]}
  PASS  REST balls strictly ascending seq
  PASS  GET /balls?since=1503 -> only seq > 1503, ascending
  PASS  GET /balls?since=abc -> 400
  PASS  GET /balls (unknown match) -> 404

4) Raw WebSocket /ws
  PASS  ws hello frame {type:"hello", instance, matchId, seq}
  PASS  ws delivers a live ball (slow cadence: admin-pumped ball reaches subscribers)
  PASS  ws ball is flat {type:"ball", seq:int, runs, score}
  PASS  ws replay + live balls strictly ascending seq
  PASS  ws since=0 replay starts at seq 1 (or first retained)
  PASS  ws ping -> pong {t, serverTime}
  PASS  ws reconnect since=3008 replays missed ball(s) first
  PASS  ws reconnect replay has no duplicate seq
  PASS  ws missing matchId -> closed 4400
  PASS  ws unknown match -> closed 4404

5) Predictions & leaderboard
  PASS  POST prediction for open window -> 201 {prediction}
  PASS  second prediction same over -> 409 ALREADY_PREDICTED
  PASS  prediction for non-open over -> 409 PREDICTION_LOCKED
  PASS  prediction without token -> 401
  PASS  GET leaderboard -> 200 {leaderboard, me}
  PASS  GET leaderboard (anon) -> 200 {leaderboard} without me

6) Chat (realtime, moderation, rate limit)
  PASS  POST chat (valid) -> 201 {message}
  PASS  chat message broadcast over /ws as {type:"chat"}
  PASS  abusive chat -> 422 MESSAGE_BLOCKED
  PASS  chat without token -> 401
  PASS  chat empty text -> 400
  PASS  6th chat attempt within 10 s -> 429 RATE_LIMITED
  PASS  429 includes Retry-After header + retryAfterSeconds

7) Ask the match (grounded)
  PASS  ask score -> 200 {answer} mentioning runs and overs
  PASS  ask unsupported -> canonical refusal (no invented answer)
  PASS  ask empty -> 400

8) Simulate endpoint (admin only)
  PASS  simulate without token -> 401
  PASS  simulate with fan token -> 403 FORBIDDEN
  PASS  simulate with admin token -> 200 {ball}
  PASS  admin-simulated ball is broadcast live on /ws

───────────────  44 passed, 0 failed  ───────────────
```

**Adaptation added this session:** `verify-live.ts` reads `simTargetMs` from `/api/health`. When cadence is slow (> 5 s), it logs in with `ADMIN_EMAIL`/`ADMIN_PASSWORD`, uses real admin `POST /api/matches/demo/simulate {count:1}` balls to trigger the live WS delivery, reconnect gap and a fresh prediction window, and still exercises the exact same 44 assertions (no checks skipped). On the fast 2 s cadence it behaves as before. `loadtest-realtime.ts` does the same pumping so fan-out is measured on slow cadence.

---

## 4. WebSocket load test (`BASE_URL=http://localhost:3000 npm run loadtest`)

```
[loadtest] cadence 45000 ms/ball (slow): pumping an admin ball every 2.5 s
[loadtest] 50 WS clients · match demo · from seq 3015 · 15s · ws://localhost:3000

[loadtest] results
  clients opened:      50/50 (socket opens: 50, errors: 0)
  frames received:     1305
  ball deliveries:     300
  duplicate balls:     0
  out-of-order/gaps:   0 (includes gaps from balls committed before a client went live)
  latency ms (server publish -> client receive): avg 2.2 · p50 2 · p95 8 · max 9
  clock skew: 0.0 ms applied (min ping RTT 2 ms; <= 5 ms treated as same-host)
```

300 deliveries = 6 real committed balls x 50 clients. Earlier (fast cadence, previous commit) the same tool measured 50/50 clients, 350 deliveries, 0 duplicates/gaps on single instance and the 2-worker cluster; see git history / earlier session logs.

---

## 5. Live data probe (real upstream, localhost production server)

Boot log excerpt:

```
[live] Cricbuzz poller started · every 2500 ms · cache fresh 1800 ms
[news] poller started · every 600 s · AI up to 6 per cycle
[server] Krikbuzz Live ready · production · single · pid 341980 · http://0.0.0.0:3000
[news] ingested 18 new / 33 seen (cricbuzz 15, espncricinfo 18)
[news] AI analysed 6 article(s) (0 model, 6 fallback)
[live] Cricbuzz update · 34 matches (live 2, break 1, upcoming 27, completed 4)
```

Endpoint probe:

```
health 200 {"status":"ok","time":"...","simTargetMs":45000,"live":true,"news":true}
live 200 matches 34 meta {"cache":"stale","stale":true,"stats":{"hits":8,"misses":10,"coalesced":1,"staleServed":0,"errors":0,"upstreamCalls":10,"upstreamErrors":0,"totalUpstreamMs":35422}}
detail cb-167520 200 scorecard 1 commentary 24 miniscore true meta.cache miss
venue Perth Stadium, Perth | status Perth Scorchers opt to bowl
news 200 articles 5 total 15 cats {"aiCount":0,"fallbackCount":15,"pending":0}
lead: Australia stumble on rain-marred opening day at MCG | International | fallback | img true
categories 200 [{"name":"International","count":11},{"name":"IPL","count":1},{"name":"T20 Leagues","count":1},{"name":"Women","count":2},{"name":"Domestic","count":0},{"name":"Analysis","count":0},{"name":"Other","count":0}]
metrics 200 status,time,pid,uptimeSec,memoryMb,live,news
page / 200 bytes 177523 hasKrikbuzz true
page /match/demo 200 bytes 103212 hasKrikbuzz true
page /match/cb-167520 200 bytes 49245 hasKrikbuzz true
page /manifest.webmanifest 200 bytes 666 hasKrikbuzz true
page /sw.js 200 bytes 5852 hasKrikbuzz true
```

Regression fix verified after rebuild: for first-innings matches, `/api/live/matches/cb-167520` now returns `miniscore.target = null`, `runsNeeded = null`, `requiredRunRate = null`, `ballsRemaining = 72` (20-over format), and the real match page renders "MLS 78/0 after 8.5 overs" instead of a fictional chase equation. `cb-148041` (Test, innings 1) and `cb-151239` (Stumps) also show `target: null`, `ballsRemaining: null` (format has no fixed over cap).

Note: the live list response can report `meta.cache = "stale"` while a background refresh runs (stale-while-revalidate); that is expected behaviour, not an error (`errors: 0`, `upstreamErrors: 0`).

---

## 6. Redesign browser QA (headless Chrome via patchright, real Chrome executable)

Script: `qa-redesign.mjs` (temp folder). For each viewport it records console errors, failed requests, horizontal overflow (`scrollWidth - clientWidth`), main headings and body background, and saves a screenshot.

| Screenshot | URL | Viewport | overflowX | Console errors | Failed requests | Main headings (sample) |
|---|---|---|---|---|---|---|
| `home-desktop.png` | `/` | 1440x900 | 0 | [] | [] | Live Scores, Cricket News, Inside the Match Centre |
| `home-mobile.png` | `/` | 390x844 | 0 | [] | [] | same |
| `home-news-tab.png` (clicks "International") | `/` | 1440x900 | 0 | [] | [] | same |
| `home-live-section.png` | `/` | 1440x900 | 0 | [] | [] | same |
| `demo-desktop.png` | `/match/demo` | 1440x900 | 0 | [] | [] | Ball by ball, Innings summaries, Predict the over, Leaderboard, Fan chat, Ask the match |
| `demo-mobile.png` | `/match/demo` | 390x844 | 0 | [] | [] | same |
| `real-match.png` | `/match/cb-167520` | 1440x900 | 0 | [] | [] | (match detail: BBL 2026-27 13th Match, Perth Scorchers vs Melbourne Stars, scorecard tables) |
| `real-match-commentary.png` (clicks Commentary) | `/match/cb-167520` | 1440x900 | 0 | [] | [] | commentary list |
| `real-match-mobile.png` | `/match/cb-167520` | 390x844 | 0 | [] | [] | same |

All pages: title present, `body` background `rgb(255, 255, 255)` (white theme), no failed network requests, no page errors. Visual review of `home-desktop.png`, `home-live-section.png`, `home-news-tab.png`, `demo-desktop.png`, `real-match.png`, `real-match-commentary.png` confirmed the white Cricbuzz-style layout (masthead, live-score rows, lead news story + category tabs, clean scorecard/commentary tables).

---

## 7. Bonus browser QA on `/match/demo` (after the redesign)

Script: `qa-bonus-run.mjs` importing `qa-bonus.mjs` (temp folder). Result JSON excerpt:

| Step | Result |
|---|---|
| Service worker ready / controller first load / after reload | `true` / `true` / `true` |
| PWA assets `/manifest.webmanifest`, `/sw.js`, `/icons/icon-192.png`, `icon-512.png`, `icon-maskable-512.png` | all 200 |
| Manifest | name "Krikbuzz — Live Cricket Scores & News", short_name "Krikbuzz", display "standalone", 3 icons, start_url "/" |
| Online snapshot mirror (`localStorage['krikbuzz.snapshot.v1.demo']`) | saved 8 ms ago, lastSeq 3024, 18 balls, 20 chat, 4 summaries |
| Ask controls | mic button present, read-aloud toggle present |
| Ask grounded answer ("What's the current score?") | "Mumbai Mavericks are 54/2 after 5.5 overs against Chennai Chargers (run rate 9.26). Aditya Rao and Kabir Singh are at the crease; Imran Qureshi is bowling." |
| Read-aloud toggle | `aria-pressed="true"` after click |
| Voice mic attempt (headless) | friendly error: "Microphone permission was denied — allow mic access in your browser to ask by voice." |
| Push bell signed out | opens auth modal |
| Sign in as seeded admin through modal | dialog closes, signed in |
| Enable wicket alerts (headless incognito) | `Notification.permission = granted`, graceful toast: "This browser window could not register for push (incognito/private mode or push service unavailable) — try a normal window."; server config enabled + public key present (test keys) |
| Offline reload (`context.setOffline(true)` + reload) | page served by service worker; banner: "Offline — showing last saved scorecard (ball #3025 · saved just now) · restored from this device. Actions are read-only until you reconnect."; has scorecard + "Ball by ball" section; offline chat note true; offline prediction note true; Ask input disabled true; cached leaderboard note true |
| Back online | WS status live again, offline banner gone |
| Console errors | only expected ones: Chrome incognito Push API notice + `ERR_INTERNET_DISCONNECTED` fetches while offline |
| Final header | Live pill, admin "Simulate ball" button visible |

---

## 8. Earlier live AI verification (26 Dec, before AI was paused)

These runs happened while `.env` had `LLM_MODE=plan2api` with the operator's key. AI is now paused (`LLM_MODE=mock`) at the operator's request, so re-running them requires re-enabling first.

- **`npm run smoke:llm`** (direct provider smoke test): all feature calls returned valid, grounded JSON; output ended with `live calls succeeded: YES`. Sample latencies: Ask in-scope ~2.2 s, Ask unsupported (classified `unsupported`) ~2.6 s; moderation blocked/benign cases as expected.
- **Live gameplay check (`live-ai-check.mjs`):** during real simulator play with Plan2API enabled, 2 new balls both received `source: "ai"` commentary (e.g. "Nikhil Raj tucks Suresh Iyer away and scampers back for a sharp couple to move the score to 126/2."), and the latest cycle's innings summaries were stored with `source: "ai"` (e.g. "Mumbai Mavericks posted 200 for 5 in 20.0 overs at a run rate of 10 against Chennai Chargers. Rohan Verma remained not out on 108 off 58 bal...").
- **News analysis validation** is covered by unit tests (`llm.test.ts`, `news-desk.test.ts`); with AI paused the news desk stores `fallback` summaries/categories until re-enabled.
- **Push:** earlier browser run confirmed `POST /api/push/subscribe` returned `201` after sign-in with a real VAPID key pair; headless incognito cannot receive a push event end-to-end (Chrome Push API restriction). True end-to-end delivery (HTTPS, normal browser, push service) must be verified on the deployment URL.

---

## 9. How to reproduce

```powershell
# from D:\project\acciojob\krikbuzz-live
docker compose up -d                      # Postgres 5433 + Redis 6379

npx tsc --noEmit                          # typecheck
npm test                                  # 157 tests (uses krikbuzz_test DB, mock LLM)
npm run build                             # Next.js + server bundle
npm start                                 # production server on :3000 (keep running)

# in a second terminal
$env:BASE_URL="http://localhost:3000"
npm run verify:live                       # 44 checks (auto-adapts to SIM_TARGET_MS)
npm run loadtest                          # 50 WS clients, 15 s (auto-pumps on slow cadence)

# pages + APIs
Invoke-RestMethod http://localhost:3000/api/health
Invoke-RestMethod http://localhost:3000/api/live/matches
Invoke-RestMethod http://localhost:3000/api/news
Invoke-RestMethod http://localhost:3000/api/metrics
```

To verify a deployed instance: `BASE_URL=https://your.domain npm run verify:live` and `BASE_URL=https://your.domain npm run loadtest` (admin creds must be in the environment so slow-cadence checks can pump balls; if the deployed server runs `SIM_TARGET_MS=2000`, no pumping is needed).
