# AI usage log

This log covers **both** kinds of AI in the project:

1. **Runtime AI** - the model-backed features inside Krikbuzz (commentary, innings summaries, Ask routing,
   chat moderation layer 2, news analysis), and how they are constrained.
2. **Development-time AI** - how AI coding assistance was used to build and verify the project.

No API key, VAPID private key, JWT secret or other credential appears in this document, in the repository,
or in AI prompts.

---

## 1. Runtime AI

### 1.1 Provider

- One interface: `LlmProvider` in `server/llm/types.ts`.
- Two implementations, selected by `server/llm/provider.ts` from env:
  - **Plan2API** (`server/llm/plan2api.ts`) - OpenAI-compatible chat-completions gateway via the official
    `openai` SDK. Defaults: base `https://api.plan2api.com/v1`, model `gemini/gemini-4-hydrogen-xhigh`,
    `reasoning_effort=low`, concurrency limit 3, JSON object response mode with one retry without
    `response_format`, `maxRetries: 0`, hard per-call deadlines that include queue wait.
  - **Mock** (`server/llm/mock.ts`) - deterministic templates, no network; used by the test suite and while AI
    is paused.
- **Current runtime mode: `LLM_MODE=mock`.** AI calls were paused by the operator on 26 Dec 2026. Every
  feature has a deterministic grounded fallback, so the product behaves identically apart from the
  `ai`/`fallback` source labels. Re-enabling is `LLM_MODE=plan2api` plus a valid `PLAN2API_KEY` and a restart.

### 1.2 What each AI feature does, and what happens if the model fails

| Feature | Model call | Output contract | Validation | Fallback when AI is off / invalid / late |
|---|---|---|---|---|
| Ball commentary | `generateCommentary({ball})` | `{line}` <= 120 chars | Non-empty, length, no URL/HTML, **every number must exist in the ball payload** | Deterministic template from the ball facts (runs, batter, bowler, wicket) |
| Innings summary (G2) | `generateSummary({facts})` | `{summary, highlights[3]}` | Grounded in innings facts, exactly 3 highlights, numeric whitelist | Grounded template summary + 3 facts highlights |
| Ask the match | `classifyAsk({question, intents})` only when deterministic routing finds no intent | `{intent, answerable, params}` | Whitelisted intent; **the model never writes the answer** - `render()` composes it from stored facts; numeric gate on the result | Canonical refusal when unanswerable; deterministic renderer otherwise |
| Chat moderation | `moderateMessage({text})` on ambiguous messages only | `{blocked, category}` | Boolean + category; failure = not blocked by AI | Layer-1 synchronous blocklist always applies; ordinary banter passes |
| News desk | `analyzeNews({title, excerpt, context, storyType, source})` | `{summary <= 200 chars, category, tags[1..5]}` | Summary numbers grounded in scraped text, category from the fixed 7, tags must appear in the source text | Keyword categoriser + excerpt summary + derived tags (`ai_status='fallback'`) |

None of these calls run on the request/commit hot path: commentary and summaries are queued after the ball
transaction commits, moderation only runs on ambiguous chat text, news analysis runs in background poller
batches, and Ask routing has an 8 s deadline. A model failure can degrade wording or categorisation, never
the live feed, scoring, or correctness of a number shown to a fan.

### 1.3 Guardrails (`server/llm/validators.ts`, `server/llm/news.ts`)

- Numeric grounding whitelist: every numeric token in the model output must come from the source facts; one
  invented run, over, run rate or milestone rejects the whole output.
- Length and shape limits; rejection of URLs, HTML tags, code fences, unexpected newlines.
- Fixed category enum for news; tags must be substrings of the source text.
- Structured JSON parsing with code-fence stripping; malformed JSON is rejected and falls back.
- Ask answers are template-rendered from stored facts, not free-form model text.
- Per-feature timeouts: commentary 10 s, summary 15 s, moderation 7 s, Ask routing 8 s, news 9 s.

### 1.4 Runtime evidence (honest status)

- **Before the pause (26 Dec):**
  - `npm run smoke:llm` - direct provider calls all returned valid grounded output; ended with
    `live calls succeeded: YES` (Ask in-scope ~2.2 s, unsupported classified `unsupported` ~2.6 s).
  - `live-ai-check.mjs` during demo play - 2 new balls, both `commentarySource: ai`; innings summaries
    stored with `source: ai` (e.g. "Mumbai Mavericks posted 200 for 5 in 20.0 overs at a run rate of 10
    against Chennai Chargers...").
  - Unit tests (`tests/llm.test.ts`, 61 tests) cover provider selection, JSON-mode retry, concurrency limiter,
    timeouts, validators and fallbacks with mocked transport.
- **After the pause (`LLM_MODE=mock`):**
  - Live `/api/news` returns `aiCount: 0, fallbackCount: 15, pending: 0`; cards are labelled *Desk brief*.
    This is expected: the news desk uses its deterministic fallback while the model is off.
  - `/api/metrics` reports the same counts; no outbound AI calls are made.
- **Not yet verified after re-enabling:** a full news cycle producing `ai_status='ai'` against the live
  gateway. This is an operator step in README section 10 (Phase 0): rotate the key, set
  `LLM_MODE=plan2api`, restart, run one cycle, check `/api/news` `aiCount > 0` and `npm run smoke:llm`.

---

## 2. Development-time AI assistance

- **Tooling:** OpenCode coding agent (DeepSeek V4.1 Flash) used as a pair-programming assistant inside the
  repository, plus headless Chrome automation (patchright) for browser QA. Every change was reviewed and
  verified by running typecheck, tests, the production build and live checks against a running server.
- **What AI assistance was used for:**
  - Scaffolding and iterating the backend services, route handlers, schema, WebSocket hub and tests.
  - Cricbuzz / ESPNcricinfo feed research and parser + fixture tests, including the stale-while-revalidate
    cache and circuit breaker.
  - Plan2API provider integration, validators, prompts and deterministic fallback templates.
  - The light/white editorial frontend redesign (portal home, match centre, real match page, PWA offline
    shell) while preserving the original aria labels and QA hooks.
  - Verification scripts (`verify:live`, `loadtest`, `probe-feeds`), browser QA scripts and documentation.
- **What the human operator decided:** product direction (portal + real data + demo match centre), the
  white/light redesign, pausing AI calls and using `LLM_MODE=mock`, the default 45 s demo cadence, the deploy
  target (Oracle Cloud Always Free + Supabase + Caddy), and all credential handling.
- **Secrets:** the Plan2API key was entered locally into a git-ignored `.env`; it was never written into
  source, docs, tests, logs or commits. It was exposed in the operator's terminal during setup, so the
  operator should rotate it before production use (noted in README section 10).
- **Known AI-assisted mistakes caught during verification** (kept here for honesty):
  - The first Cricbuzz detail parser rendered a chase equation in first innings when upstream sent
    `target: null, remRunsToWin: 0`; fixed in `server/providers/cricbuzz.ts` and covered by a regression
    test.
  - The slow-cadence simulator broke the original fast `verify:live`/`loadtest` assumptions; both scripts were
    made cadence-aware (reading `health.simTargetMs`) and pump admin balls on slow pace while preserving all
    44 contract checks.
  - `tests/api.test.ts` initially deep-equalled the old `{status:'ok'}` health payload; updated to assert
    the current fields.
  - `GET /api/health` was extended from `{status:'ok'}` to `{status, time, simTargetMs, live, news}`; this
    is additive and still satisfies the required `status: "ok"` contract.
  - Some earlier component copy used em dashes; they are valid UTF-8 but render as mojibake in non-UTF-8
    Windows consoles. New copy sticks to plain ASCII where practical.

---

## 3. Development AI usage by area (summary)

| Area | AI assistance | Human review / verification |
|---|---|---|
| Auth, matches, predictions, chat, WS hub | Generated + iterated with the agent | Unit + integration tests (157 total), `verify:live` 44 checks, `loadtest` |
| Cricbuzz live + news pipeline | Parser design, fixtures, cache/breaker, bug fixes | 19 parser tests, 9 cache tests, 9 news-desk tests, live endpoint probes |
| Plan2API provider + news analysis | Provider, prompts, validators, fallbacks | 61 LLM tests, smoke test and live gameplay check before pause |
| Light frontend redesign | Components, theme, responsive layouts | Typecheck, build, browser QA screenshots on desktop/mobile (0 errors, 0 overflow) |
| PWA / push / voice bonus | Service worker, hooks, UI states | Unit tests (`push.test.ts`), browser QA (SW control, offline restore, push bell, mic fallback) |
| Deploy artifacts + docs | Dockerfile, compose, Caddyfile, runbook, README/ARCHITECTURE/docs | Reviewed by operator; deployment run is operator-side |

Full commands and outputs: [`TEST_RESULTS.md`](./TEST_RESULTS.md). Product and roadmap: [`../README.md`](../README.md).
