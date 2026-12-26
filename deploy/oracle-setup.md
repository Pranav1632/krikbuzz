# Deploying Krikbuzz Live on Oracle Cloud Always Free (ARM, Mumbai/Hyderabad)

This is the exact runbook used for the live link. Everything runs on one Always Free **Ampere A1**
VM (2 OCPU / 6–8 GB RAM, Ubuntu 24.04) in the home region **Mumbai or Hyderabad**, with:

- **Caddy** on `:80/:443` → automatic Let's Encrypt HTTPS + WebSocket reverse proxy
- **app** → the single Docker image (Next.js 16 UI + REST + raw `/ws` hub + simulator + jobs), 2 cluster workers
- **redis** → private Docker network only (pub/sub fan-out, rate limit, simulator leader lease)
- **Supabase Postgres** (Mumbai pooler, `sslmode=require`) as the durable database
- **Plan2API** (`gemini/gemini-4-hydrogen-xhigh`) as the LLM gateway
- **VAPID** keys for wicket push notifications (HTTPS required — Caddy provides it)

> 2 GB fallback (DigitalOcean Bangalore / other): same image + compose, set `WEB_CONCURRENCY=1`.

---

## 0. Prerequisites

| What | Where |
|---|---|
| Domain (e.g. `live.yourdomain.in`) | Any registrar; an **A record** pointing at the VM's reserved public IP |
| Supabase project (Mumbai / `ap-south-1`) | Copy the **pooled** connection string (port `6543`) |
| Plan2API key | From the Plan2API dashboard — paste only into `deploy/.env` on the VM |
| Oracle Cloud account | Always Free tier, home region Mumbai/Hyderabad |

Create the A record **before** starting Caddy so the first Let's Encrypt challenge succeeds.

---

## 1. Create the VM + networking

1. Oracle Cloud → **Compute → Instances → Create instance**.
2. Image: **Canonical Ubuntu 24.04**. Shape: **VM.Standard.A1.Flex** — 2 OCPUs, 6–12 GB RAM
   (Always Free allowance: 4 OCPU / 24 GB total). If A1 capacity is unavailable in your region,
   retry later or fall back to the 2 GB plan above.
3. Add your SSH public key, create the instance, then reserve a **public IPv4** and attach it.
4. **Security List / NSG**: add ingress rules for TCP `80` and TCP `443` from `0.0.0.0/0`.
   Do **not** open `3000`, `5432` or `6379`.
5. Ubuntu images ship with restrictive `iptables` rules — allow 80/443 inside the VM too:

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

---

## 2. Install Docker + clone the repo

```bash
ssh ubuntu@<VM_PUBLIC_IP>

curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker          # or log out / back in

git clone https://github.com/Pranav1632/krikbuzz.git krikbuzz-live
cd krikbuzz-live
```

---

## 3. Configure `deploy/.env`

```bash
cp deploy/env.production.example deploy/.env
chmod 600 deploy/.env

# Generate real secrets
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(48).toString('hex'))"
node -e "const {generateVAPIDKeys}=require('web-push'); console.log(generateVAPIDKeys())"
```

Edit `deploy/.env` and fill in:

- `DOMAIN`, `ACME_EMAIL`, `PUBLIC_URL=https://<DOMAIN>`
- `DATABASE_URL` (Supabase pooler string incl. `sslmode=require`), `DATABASE_SSL=true`
- `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`, `SEED_FAN_*` (rotate all defaults)
- `PLAN2API_KEY` (leave `LLM_MODE=plan2api`; with no key the app safely uses grounded templates)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:you@<domain>`

`.env` is gitignored (`deploy/.env*`) and `.dockerignore` excludes it from the image — secrets
never enter Git or the container build context.

> Auth requirement: Supabase pooler needs the database password URL-encoded if it contains
> special characters. The app applies the schema and seeds the demo match/admin idempotently on
> first boot.

---

## 4. Build and start

```bash
cd deploy
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps        # app should become "healthy"
docker compose -f docker-compose.prod.yml logs -f app
```

Expected log lines:

```
[server] Krikbuzz Live ready · production · worker#0 · pid ... · http://0.0.0.0:3000 ...
[server] primary ... forked 2 workers (shared Postgres + Redis bus + lease)
```

Caddy obtains the TLS certificate automatically on first request to `https://<DOMAIN>`.

---

## 5. Verify from your laptop

```bash
# 1) Basic health + HTTPS
curl -sS https://<DOMAIN>/api/health

# 2) Full contract suite (health, auth, matches, REST + WS replay/live, predictions,
#    leaderboard, chat moderation + rate limit, grounded Ask, admin simulate)
cd krikbuzz-live
$env:BASE_URL="https://<DOMAIN>"; npm run verify:live     # Windows PowerShell
# BASE_URL=https://<DOMAIN> npm run verify:live           # macOS / Linux

# 3) Realtime latency against the live link (run from India if possible)
$env:BASE_URL="https://<DOMAIN>"; $env:LOAD_CLIENTS="50"; $env:LOAD_DURATION_S="20"; npm run loadtest
```

Save the outputs into `docs/TEST_RESULTS.md`.

Manual bonus checks on the live HTTPS link (Chrome desktop / Android):

1. **PWA**: DevTools → Application → Manifest shows *Krikbuzz Live* with 192/512/maskable icons;
   Application → Service Workers shows `/sw.js` activated. Go offline (DevTools → Network →
   Offline) and hard-reload → cached app shell + scorecard + feed render with the amber
   "Offline — showing last saved scorecard (ball #N)" banner. Come back online → reconnects with
   `since=lastSeq` and catches up.
2. **Push**: sign in → click the bell icon in the header ("Enable wicket alerts") → allow
   notifications → wait for / admin-simulate a wicket → OS notification "Wicket! 🏏 ..." arrives;
   clicking it focuses the app.
3. **Voice Ask**: in "Ask the match", tap the mic → say "who is the top scorer" → question fills
   and submits; toggle "Speak" to have answers read aloud (Chrome/Edge; the controls hide
   gracefully where Web Speech is unsupported).

---

## 6. Operations

```bash
cd ~/krikbuzz-live
git pull
cd deploy && docker compose -f docker-compose.prod.yml up -d --build   # rolling rebuild
docker compose -f docker-compose.prod.yml logs --tail=100 app
```

- **Rotating credentials**: edit `deploy/.env` then `docker compose ... up -d` (recreates app).
- **Backups**: data lives in Supabase (managed backups). Redis is intentionally ephemeral
  (pub/sub + leases rebuild automatically).
- **Reboot-safe**: all services have `restart: unless-stopped`; simulator state lives in Postgres,
  so after a restart the sim loop resumes and catches up automatically (`lastSeq` never resets).
- **Troubleshooting**:
  - `app` unhealthy → `docker compose logs app`; usually `DATABASE_URL` password encoding or
    Supabase pooler paused.
  - WebSocket not connecting → confirm DNS points at the VM and ports 80/443 are open in **both**
    the Oracle Security List and the VM `iptables`.
  - Push not arriving → site must be HTTPS; check VAPID keys are set (`GET /api/push/public-key`
    returns `enabled: true`) and notifications are allowed for the site.
