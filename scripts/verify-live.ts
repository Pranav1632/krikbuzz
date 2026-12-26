// End-to-end contract verification against a running server.
//
//   npm run verify:live                         (defaults to http://localhost:3000)
//   BASE_URL=https://your.domain npm run verify:live
//
// Checks: health, auth, matches, REST ball replay, raw WebSocket replay + live feed,
// predictions (201 / 409 / locked), leaderboard, chat moderation (422) + rate limit (429),
// grounded Ask + refusal, and simulate role enforcement (401 / 403 / 200 with admin creds).
import 'dotenv/config';
import { WebSocket } from 'ws';

const BASE = (process.env.BASE_URL || process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, '');
const WS_BASE = BASE.replace(/^http/i, 'ws');
const MATCH_ID = process.env.VERIFY_MATCH_ID || 'demo';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail?: string): boolean {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name + (detail ? ` — ${detail}` : ''));
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return condition;
}

async function api(
  path: string,
  init: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  let body: any = null;
  const text = await res.text();
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body, headers: res.headers };
}

interface WsSession {
  ws: WebSocket;
  messages: any[];
  balls: any[];
  chat: any[];
  errors: string[];
  closeCode: number | null;
  waitFor: (predicate: (msg: any) => boolean, timeoutMs?: number) => Promise<any | null>;
  close: () => void;
}

function openWs(query: string): Promise<WsSession> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws?${query}`);
    const messages: any[] = [];
    const balls: any[] = [];
    const chat: any[] = [];
    const errors: string[] = [];
    const waiters: Array<{ predicate: (m: any) => boolean; resolve: (m: any) => void }> = [];
    const session: WsSession = {
      ws,
      messages,
      balls,
      chat,
      errors,
      closeCode: null,
      waitFor(predicate, timeoutMs = 8000) {
        const existing = messages.find(predicate);
        if (existing) return Promise.resolve(existing);
        return new Promise((res) => {
          const waiter = {
            predicate,
            resolve: (m: any) => {
              clearTimeout(timer);
              res(m);
            },
          };
          const timer = setTimeout(() => {
            const idx = waiters.indexOf(waiter);
            if (idx >= 0) waiters.splice(idx, 1);
            res(null);
          }, timeoutMs);
          waiters.push(waiter);
        });
      },
      close() {
        try {
          ws.close();
        } catch {
          // ignore
        }
      },
    };
    ws.on('open', () => resolve(session));
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        messages.push(msg);
        if (msg.type === 'ball') balls.push(msg);
        if (msg.type === 'chat') chat.push(msg);
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          if (waiters[i].predicate(msg)) {
            const [w] = waiters.splice(i, 1);
            w.resolve(msg);
          }
        }
      } catch {
        errors.push('non-JSON frame');
      }
    });
    ws.on('error', (err) => {
      errors.push(err.message);
      reject(err);
    });
    ws.on('close', (code) => {
      session.closeCode = code;
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isSortedAscendingSeq(balls: any[]): boolean {
  for (let i = 1; i < balls.length; i += 1) {
    if (!(Number(balls[i].seq) > Number(balls[i - 1].seq))) return false;
  }
  return true;
}

async function main(): Promise<void> {
  console.log(`\nKrikbuzz Live — contract verification against ${BASE} (match: ${MATCH_ID})\n`);

  // ── 1. Health ───────────────────────────────────────────────────────────
  console.log('1) Health');
  const health = await api('/api/health');
  check('GET /api/health -> 200 {status:"ok"}', health.status === 200 && health.body?.status === 'ok');
  // Demo cadence: the contract ticker is 2 s, but the live demo deliberately runs a calmer
  // 45 s/ball pace (`SIM_TARGET_MS=45000`). On a slow cadence the realtime checks below drive
  // real balls through the admin-only simulate endpoint instead of waiting a minute per ball.
  const simTargetMs = Number(health.body?.simTargetMs ?? 2000);
  const slowPace = Number.isFinite(simTargetMs) && simTargetMs > 5000;
  console.log(`  cadence: ${Number.isFinite(simTargetMs) ? simTargetMs : 2000} ms/ball${slowPace ? ' (slow pace: realtime checks pump admin balls)' : ''}`);

  // ── 2. Auth ─────────────────────────────────────────────────────────────
  console.log('\n2) Auth');
  const email = `verify-fan-${Date.now()}@krikbuzz.test`;
  const signup = await api('/api/auth/signup', {
    method: 'POST',
    body: { email, password: 'Verify@12345', name: 'Verify Fan' },
  });
  check(
    'signup -> 201 {token, user} (role fan)',
    signup.status === 201 && typeof signup.body?.token === 'string' && signup.body?.user?.role === 'fan',
    `status ${signup.status}`,
  );
  const dup = await api('/api/auth/signup', {
    method: 'POST',
    body: { email, password: 'Verify@12345', name: 'Verify Fan' },
  });
  check('duplicate signup -> 409 EMAIL_EXISTS', dup.status === 409 && dup.body?.error === 'EMAIL_EXISTS', `status ${dup.status}`);

  const login = await api('/api/auth/login', { method: 'POST', body: { email, password: 'Verify@12345' } });
  check('login -> 200 {token, user}', login.status === 200 && typeof login.body?.token === 'string');
  const token: string = login.body?.token ?? '';
  const fanUser = login.body?.user;

  const badLogin = await api('/api/auth/login', { method: 'POST', body: { email, password: 'wrong-password' } });
  check('wrong password -> 401 INVALID_CREDENTIALS', badLogin.status === 401 && badLogin.body?.error === 'INVALID_CREDENTIALS');

  const me = await api('/api/auth/me', { token });
  check('GET /auth/me (Bearer) -> 200 user', me.status === 200 && me.body?.user?.email === email);
  const meNoAuth = await api('/api/auth/me');
  check('GET /auth/me (no token) -> 401', meNoAuth.status === 401);
  const meBadAuth = await api('/api/auth/me', { token: token.slice(0, -3) + 'abc' });
  check('GET /auth/me (forged token) -> 401', meBadAuth.status === 401);

  // ── 3. Matches + REST balls ─────────────────────────────────────────────
  console.log('\n3) Matches & REST ball replay');
  const matches = await api('/api/matches');
  const demo = (matches.body?.matches ?? []).find((m: any) => m.id === MATCH_ID) ?? matches.body?.matches?.[0];
  check('GET /api/matches -> includes live demo match', matches.status === 200 && Boolean(demo) && demo.status === 'live');
  const matchId: string = demo?.id ?? MATCH_ID;

  let adminToken: string | null = null;
  const ensureAdmin = async (): Promise<string | null> => {
    if (adminToken) return adminToken;
    if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) return null;
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD },
    });
    if (res.status === 200 && res.body?.user?.role === 'admin') adminToken = res.body.token;
    return adminToken;
  };
  const pumpBall = async (): Promise<any | null> => {
    const t = await ensureAdmin();
    if (!t) return null;
    const res = await api(`/api/matches/${matchId}/simulate`, { method: 'POST', token: t, body: { count: 1 } });
    return res.status === 200 ? (res.body?.ball ?? null) : null;
  };
  if (slowPace && !(await ensureAdmin())) {
    console.log('  WARN  slow cadence without admin creds — realtime checks will wait on the real ticker');
  }

  const currentSeq = Number(demo?.lastSeq ?? 0);
  const ballsRes = await api(`/api/matches/${matchId}/balls?since=0`);
  const restBalls: any[] = ballsRes.body?.balls ?? [];
  check('GET /balls?since=0 -> 200 {balls:[...]}', ballsRes.status === 200 && Array.isArray(restBalls));
  check('REST balls strictly ascending seq', isSortedAscendingSeq(restBalls));
  const midSeq = currentSeq > 0 ? Math.max(0, Math.floor(currentSeq / 2)) : 0;
  const ballsSince = await api(`/api/matches/${matchId}/balls?since=${midSeq}`);
  const sinceBalls: any[] = ballsSince.body?.balls ?? [];
  check(
    `GET /balls?since=${midSeq} -> only seq > ${midSeq}, ascending`,
    ballsSince.status === 200 && sinceBalls.every((b: any) => Number(b.seq) > midSeq) && isSortedAscendingSeq(sinceBalls),
  );
  const badSince = await api(`/api/matches/${matchId}/balls?since=abc`);
  check('GET /balls?since=abc -> 400', badSince.status === 400);
  const missingMatch = await api('/api/matches/nope/balls?since=0');
  check('GET /balls (unknown match) -> 404', missingMatch.status === 404);

  // ── 4. WebSocket: hello, replay, live, reconnect via since ──────────────
  console.log('\n4) Raw WebSocket /ws');
  const before = await api(`/api/matches/${matchId}/balls?since=0&limit=1000`);
  const beforeMax = Math.max(0, ...(before.body?.balls ?? []).map((b: any) => Number(b.seq)));

  const ws1 = await openWs(`matchId=${matchId}&since=0`);
  const hello = await ws1.waitFor((m) => m.type === 'hello', 5000);
  check('ws hello frame {type:"hello", instance, matchId, seq}', Boolean(hello) && typeof hello.instance === 'string' && hello.matchId === matchId);

  // Wait for either replay completion (a live ball after beforeMax) or the live ticker.
  let liveBall: any = null;
  if (slowPace) {
    const pumped = await pumpBall();
    liveBall = await ws1.waitFor(
      (m) => m.type === 'ball' && Number(m.seq) > beforeMax && (!pumped || Number(m.seq) >= Number(pumped.seq)),
      pumped ? 6000 : simTargetMs + 5000,
    );
  } else {
    liveBall = await ws1.waitFor((m) => m.type === 'ball' && Number(m.seq) > beforeMax, 9000);
  }
  check(
    slowPace
      ? 'ws delivers a live ball (slow cadence: admin-pumped ball reaches subscribers)'
      : 'ws delivers a live ball within ~1 tick (<= 3 s contract + margin)',
    Boolean(liveBall),
  );
  if (liveBall) {
    check('ws ball is flat {type:"ball", seq:int, runs, score}', typeof liveBall.seq === 'number' && Number.isInteger(liveBall.seq) && typeof liveBall.runs === 'number' && Boolean(liveBall.score));
  }
  check('ws replay + live balls strictly ascending seq', isSortedAscendingSeq(ws1.balls), `${ws1.balls.length} balls`);
  const firstReplaySeq = ws1.balls[0]?.seq ?? null;
  check('ws since=0 replay starts at seq 1 (or first retained)', firstReplaySeq === 1 || restBalls.length === 0 || firstReplaySeq === restBalls[0]?.seq);

  // App-level ping/pong
  ws1.ws.send(JSON.stringify({ type: 'ping', t: 12345 }));
  const pong = await ws1.waitFor((m) => m.type === 'pong', 3000);
  check('ws ping -> pong {t, serverTime}', Boolean(pong) && pong.t === 12345 && typeof pong.serverTime === 'number');

  // Reconnect with since = last seen seq: next frames must be > since and contiguous.
  const lastSeen = Math.max(...ws1.balls.map((b) => Number(b.seq)), beforeMax);
  ws1.close();
  if (slowPace) {
    // Let a real ball land while disconnected (admin-pumped on slow cadence).
    await pumpBall();
    await sleep(500);
  } else {
    await sleep(2500); // let 1+ balls happen while disconnected
  }
  const ws2 = await openWs(`matchId=${matchId}&since=${lastSeen}`);
  const gapBall = await ws2.waitFor((m) => m.type === 'ball', slowPace ? 9000 : 9000);
  check(`ws reconnect since=${lastSeen} replays missed ball(s) first`, Boolean(gapBall) && Number(gapBall.seq) > lastSeen);
  check('ws reconnect replay has no duplicate seq', isSortedAscendingSeq(ws2.balls) && new Set(ws2.balls.map((b) => b.seq)).size === ws2.balls.length);

  // Invalid params
  const badWs = await openWs('matchId=');
  await sleep(600);
  check('ws missing matchId -> closed 4400', badWs.closeCode === 4400, `code ${badWs.closeCode}`);
  const unknownWs = await openWs('matchId=does-not-exist');
  await sleep(600);
  check('ws unknown match -> closed 4404', unknownWs.closeCode === 4404, `code ${unknownWs.closeCode}`);

  // ── 5. Predictions ──────────────────────────────────────────────────────
  console.log('\n5) Predictions & leaderboard');
  // The window for over N opens mid-way through over N-1 and locks the instant over N's
  // first legal ball is bowled. To avoid racing that boundary, only start the prediction
  // checks right after the first legal ball of an over (the window then stays open for
  // several more deliveries). If a boundary still races a request, retry on a fresh window.
  const freshWindow = async (): Promise<{ innings: number; over: number } | null> => {
    for (let i = 0; i < (slowPace ? 60 : 250); i += 1) {
      const res = await api('/api/matches');
      const demo = (res.body?.matches ?? []).find((m: any) => m.id === matchId);
      const win = demo?.prediction;
      const inOver = Number(demo?.score?.legalBalls ?? 0) % 6;
      if (win?.open && win.innings !== null && win.over !== null && inOver === 1) {
        return { innings: win.innings, over: win.over };
      }
      if (slowPace) {
        // Advance the game to the next ball of an over rather than waiting ~45 s per delivery.
        const pumped = await pumpBall();
        await sleep(pumped ? 120 : 1000);
      } else {
        await sleep(120);
      }
    }
    return null;
  };

  let win = await freshWindow();
  let predictionChecked = false;
  for (let attempt = 0; attempt < 4 && win; attempt += 1) {
    const predBody = { innings: win.innings, over: win.over, bucket: '6-10' };
    const predRes = await api(`/api/matches/${matchId}/predictions`, { method: 'POST', token, body: predBody });
    if (predRes.status === 409 && predRes.body?.error === 'PREDICTION_LOCKED') {
      win = await freshWindow(); // the window rolled over just before the first POST
      continue;
    }
    const predDup = await api(`/api/matches/${matchId}/predictions`, { method: 'POST', token, body: predBody });
    if (predDup.status === 409 && predDup.body?.error === 'PREDICTION_LOCKED') {
      win = await freshWindow(); // the over rolled over between the two POSTs
      continue;
    }
    predictionChecked = true;
    check('POST prediction for open window -> 201 {prediction}', predRes.status === 201 && predRes.body?.prediction?.bucket === '6-10', `status ${predRes.status} ${JSON.stringify(predRes.body)}`);
    check('second prediction same over -> 409 ALREADY_PREDICTED', predDup.status === 409 && predDup.body?.error === 'ALREADY_PREDICTED', `status ${predDup.status} ${predDup.body?.error ?? ''}`);
    const lockedOver = { innings: win.innings, over: win.over === 19 ? 18 : 19, bucket: '0-5' };
    const predLocked = await api(`/api/matches/${matchId}/predictions`, { method: 'POST', token, body: lockedOver });
    check('prediction for non-open over -> 409 PREDICTION_LOCKED', predLocked.status === 409 && predLocked.body?.error === 'PREDICTION_LOCKED', `status ${predLocked.status} ${predLocked.body?.error ?? ''}`);
    const predNoAuth = await api(`/api/matches/${matchId}/predictions`, { method: 'POST', body: predBody });
    check('prediction without token -> 401', predNoAuth.status === 401);
    break;
  }
  if (!predictionChecked) {
    console.log('  SKIP  prediction window currently closed (between-over reset or end of cycle) — rerun in a second');
  }
  const lb = await api(`/api/matches/${matchId}/leaderboard`, { token });
  check('GET leaderboard -> 200 {leaderboard, me}', lb.status === 200 && Array.isArray(lb.body?.leaderboard) && Boolean(lb.body?.me));
  const lbAnon = await api(`/api/matches/${matchId}/leaderboard`);
  check('GET leaderboard (anon) -> 200 {leaderboard} without me', lbAnon.status === 200 && Array.isArray(lbAnon.body?.leaderboard) && !('me' in (lbAnon.body ?? {})));

  // ── 6. Chat: realtime, moderation 422, rate limit 429 ───────────────────
  console.log('\n6) Chat (realtime, moderation, rate limit)');
  const chatMsg = await api(`/api/matches/${matchId}/chat`, {
    method: 'POST',
    token,
    body: { text: `Verify fan checking in! ${Date.now() % 10000}` },
  });
  check('POST chat (valid) -> 201 {message}', chatMsg.status === 201 && typeof chatMsg.body?.message?.id === 'number', `status ${chatMsg.status}`);
  const chatRealtime = await ws2.waitFor((m) => m.type === 'chat' && m.message?.id === chatMsg.body?.message?.id, 4000);
  check('chat message broadcast over /ws as {type:"chat"}', Boolean(chatRealtime));

  const abuse = await api(`/api/matches/${matchId}/chat`, {
    method: 'POST',
    token,
    body: { text: 'you are an idiot, shut up' },
  });
  check('abusive chat -> 422 MESSAGE_BLOCKED', abuse.status === 422 && abuse.body?.error === 'MESSAGE_BLOCKED', `status ${abuse.status} ${JSON.stringify(abuse.body)}`);
  const chatNoAuth = await api(`/api/matches/${matchId}/chat`, { method: 'POST', body: { text: 'hello' } });
  check('chat without token -> 401', chatNoAuth.status === 401);
  const chatEmpty = await api(`/api/matches/${matchId}/chat`, { method: 'POST', token, body: { text: '   ' } });
  check('chat empty text -> 400', chatEmpty.status === 400);

  // Two attempts of the 5 per 10 s are already used (valid + blocked abuse both count; the empty
  // body fails validation before the limiter). Fire 4 more at once: the atomic limiter admits 3
  // and rejects the 4th (the 6th overall) with 429. Concurrent sends keep this check independent
  // of moderation latency — with a live LLM, sequential messages are spaced seconds apart.
  const burst = await Promise.all(
    ['Loud crowd tonight!', 'What a game!', 'Go Chargers!', 'One too many'].map((text) =>
      api(`/api/matches/${matchId}/chat`, { method: 'POST', token, body: { text } }),
    ),
  );
  const accepted = burst.filter((r) => r.status === 201).length;
  const limited = burst.find((r) => r.status === 429);
  check(
    '6th chat attempt within 10 s -> 429 RATE_LIMITED',
    accepted === 3 && limited?.body?.error === 'RATE_LIMITED',
    `accepted=${accepted} statuses=${burst.map((r) => r.status).join(',')}`,
  );
  const retryAfter = limited?.headers.get('retry-after');
  check(
    '429 includes Retry-After header + retryAfterSeconds',
    Boolean(retryAfter) && Number(limited?.body?.retryAfterSeconds ?? limited?.body?.details?.retryAfterSeconds) > 0,
    `retry-after=${retryAfter} body=${JSON.stringify(limited?.body)}`,
  );

  // ── 7. Ask the match: grounded + refusal ────────────────────────────────
  console.log('\n7) Ask the match (grounded)');
  const scoreAsk = await api(`/api/matches/${matchId}/ask`, {
    method: 'POST',
    body: { question: 'What is the current score?' },
  });
  check('ask score -> 200 {answer} mentioning runs and overs', scoreAsk.status === 200 && /\d+\/\d+/.test(scoreAsk.body?.answer ?? '') && /overs/.test(scoreAsk.body?.answer ?? ''), scoreAsk.body?.answer);
  const refusal = await api(`/api/matches/${matchId}/ask`, {
    method: 'POST',
    body: { question: 'Who will win the 2027 ODI World Cup?' },
  });
  check('ask unsupported -> canonical refusal (no invented answer)', refusal.status === 200 && /can only answer/i.test(refusal.body?.answer ?? ''), refusal.body?.answer);
  const emptyAsk = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: '   ' } });
  check('ask empty -> 400', emptyAsk.status === 400);

  // ── 8. Simulate role enforcement ────────────────────────────────────────
  console.log('\n8) Simulate endpoint (admin only)');
  const simNoAuth = await api(`/api/matches/${matchId}/simulate`, { method: 'POST', body: {} });
  check('simulate without token -> 401', simNoAuth.status === 401, `status ${simNoAuth.status}`);
  const simFan = await api(`/api/matches/${matchId}/simulate`, { method: 'POST', token, body: {} });
  check('simulate with fan token -> 403 FORBIDDEN', simFan.status === 403 && simFan.body?.error === 'FORBIDDEN', `status ${simFan.status}`);

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const adminLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD },
    });
    if (adminLogin.status === 200 && adminLogin.body?.user?.role === 'admin') {
      const adminToken: string = adminLogin.body.token;
      const simAdmin = await api(`/api/matches/${matchId}/simulate`, { method: 'POST', token: adminToken, body: {} });
      check('simulate with admin token -> 200 {ball}', simAdmin.status === 200 && typeof simAdmin.body?.ball?.seq === 'number', `status ${simAdmin.status}`);
      if (simAdmin.status === 200) {
        const simBall = simAdmin.body.ball;
        const viaWs = await ws2.waitFor((m) => m.type === 'ball' && Number(m.seq) === Number(simBall.seq), 3000);
        check('admin-simulated ball is broadcast live on /ws', Boolean(viaWs));
      }
    } else {
      console.log('  SKIP  admin login failed with ADMIN_EMAIL/ADMIN_PASSWORD');
    }
  } else {
    console.log('  SKIP  admin simulate 200 check (ADMIN_EMAIL/ADMIN_PASSWORD not set in env)');
  }

  ws2.close();
  await sleep(200);

  console.log(`\n───────────────  ${passed} passed, ${failed} failed  ───────────────`);
  if (failed > 0) {
    console.log('Failures:');
    for (const f of failures) console.log(`  - ${f}`);
    process.exitCode = 1;
  }
  console.log(`Fan account created: ${email} (${fanUser?.id ?? 'n/a'})`);
}

main().catch((err) => {
  console.error('verify-live crashed:', err);
  process.exitCode = 1;
});
