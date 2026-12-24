# Krikbuzz Live

A live T20 cricket scoreboard, prediction game, fan chat, match Q&A, innings summaries, wicket push alerts, and offline scorecard built with **Express + TypeScript + PostgreSQL (Neon)**, **WebSockets**, **Gemini Flash-Lite + Groq (free tiers)**, and **Next.js + Tailwind CSS**.

Detailed system diagram, data model, trade-offs, reconnect design, AI fact-checking, and 100,000-fan scaling limits live in **[ARCHITECTURE.md](ARCHITECTURE.md)**.

## Live links

- **API:** https://krikbuzz-live-hcnu.onrender.com (`HTTP 200` on `/api/health`)
- **WebSocket:** `wss://krikbuzz-live-hcnu.onrender.com/ws`
- **Web app:** https://web-blush-gamma-77.vercel.app *(currently returns `HTTP 404 DEPLOYMENT_NOT_FOUND` — confirm active Vercel URL)*

## Test logins (for judging)

> Pending confirmation from the repo owner. Provide one **fan** account and one **admin** account created only for judging so both `POST /api/auth/login` calls can be verified live (do not put personal passwords here).

## Local setup

Requires **Node.js 20+** (22 recommended) and a **PostgreSQL** database (Neon or local Postgres).

```bash
# 1. Backend
cd server
cp .env.example .env      # fill in DATABASE_URL, JWT_SECRET (32+ chars), ADMIN_*, and optional AI/VAPID/REDIS keys
npm install
npm run seed              # creates tables and seeds/updates the admin account
npm start                 # runs on http://localhost:4000

# 2. Frontend (in a second terminal)
cd web
cp .env.example .env.local
npm install
npm run dev               # runs on http://localhost:3000
```

Useful verification commands:

```bash
npm --prefix server run typecheck
npm --prefix server test
npm --prefix web run typecheck
npm --prefix web test
npm --prefix web run build
node server/load-test.mjs wss://krikbuzz-live-hcnu.onrender.com/ws 50
```

## Environment variables (`.env.example` check)

Both [server/.env.example](server/.env.example) and [web/.env.example](web/.env.example) were checked against every `process.env.*` read in code and contain **placeholders only** (no real keys):

- **`server/.env.example` (25 vars):** `DATABASE_URL`, `PORT`, `CORS_ORIGIN`, `TRUST_PROXY`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `COMMENTARY_PROVIDER`, `SUMMARY_PROVIDER`, `ASK_PROVIDER`, `MODERATION_PROVIDER`, `GROQ_API_KEY`, `GROQ_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `COMMENTARY_AI_BATCH_SIZE`, `COMMENTARY_AI_RPM`, `COMMENTARY_AI_RPD`, `ASK_RATE_LIMIT_MAX`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `REDIS_URL`.
- **`web/.env.example` (3 vars):** `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL`, `NEXT_PUBLIC_MATCH_ID`.
- Platform-only (not read by app code): `NODE_VERSION=22` on Render.

## Feature status table

| ID | Feature | Status | How it was verified |
| :--- | :--- | :---: | :--- |
| **M1** | Auth, bcrypt, HS256 JWT, `fan`/`admin` roles, admin-only `POST /simulate`, rate limit, CORS, `trust proxy` | **Done** | Server tests (`auth.test.ts`, 54/54 suite) and live Render checks: signup `201` (`fan`), duplicate `409`, wrong login `401`, valid login `200`, simulate unauth `401` / fan `403`. |
| **M2** | Fictional teams (11 players, 6 bowlers each), cricket rules, pure `computeScorecard`, restart resume, increasing `seq` | **Done** | Unit tests covering strike rotation, over swaps, wides/no-balls, wickets, innings change, match loop, and old balls without player names. Live Render scorecard returned `200`. |
| **M3** | Next.js + Tailwind mobile-first (360px+) UI, liquid glass theme, reconnect with `lastSeq`, loading/empty/error states, accessibility | **Partial** | `web` typecheck, **26/26** tests (`liveFeed.test.ts`, `voice.test.ts`, `wicketOverlay.test.ts`, `offlineScorecard.test.ts`), and `next build` passed. Old Vercel live URL returns `404 DEPLOYMENT_NOT_FOUND`, and automated Chrome visual checks could not attach here. |
| **M4** | Predictions (`0-5`, `6-10`, `11+`), lock on first ball incl. extras, unique constraint, atomic scoring (10/3/0), leaderboard (no emails) | **Done** | Server tests (`predictions.test.ts`, including simultaneous duplicate & first-ball race tests, mid-over end, voided over, restart reconciliation) and live Render check: create `201`, duplicate `409`, leaderboard `200` (`no emails`). |
| **M5** | Fan chat over WebSocket, 5 msgs / 10s (`429`), local EN/HI/KN/romanised blocklist + AI moderation (`422`), 2s timeout fail-closed (`503`) | **Done** | Server tests (`chat.test.ts`) and live Render checks: normal chat `201`, abusive text `422`, burst `201, 201, 201, 201, 429, 429`. |
| **M6** | Non-blocking fact-checked AI commentary (`1` batched call/over, visible fans only) + code-computed "Ask the match" | **Partial** | Ask verified live (`200` factual answer, `200` refusal on predictions, keyword fallback). Commentary verified live on Gemini Flash-Lite (`23/30` balls AI = `76.7%`, up from `33/60` = `55.0%` before fix); templates fill the rest due to free-tier limits/batch fallbacks. |
| **M7** | Deployment, live 50-client load test, reconnect check, README & ARCHITECTURE docs, secret scan | **Partial** | Backend live on Render (`200`), 50-client live WS load test passed (`max spread 758.52 ms`, `10/10` reconnected, `0` missed/repeated/out-of-order), Git history secret scan clean (`0` real keys). Old Vercel URL returns `404`. |
| **G1** | Optional Redis pub/sub, single-leader simulator election, safe failover, shared chat/ask rate limits (`REDIS_URL`) | **Partial** | Tested with two real local Express+WS instances over an in-memory cluster hub (`cluster.test.ts`). **Not tested with a real Redis server** (no local `redis-server` installed). |
| **G2** | Wicket Web Push notifications (opt-in button, VAPID keys, Postgres storage, `404`/`410` cleanup, iOS Home Screen guidance) | **Done** | Server tests (`push.test.ts`, incl. slow push not delaying ball broadcast), web tests (`push.test.ts`), and live Render `GET /api/push/public-key` returning `200 {"enabled":true,...}`. Real iPhone Home Screen delivery not tested here. |
| **Bonus** | AI innings summary (3 highlights, `GET /summaries`, WS `type: "summary"`) | **Done** | Unit tests (`summary.test.ts`) and live Render verified Match 59 Innings 2 `source: "ai"`. |
| **Bonus** | Voice Ask (`en-IN` STT/TTS, Stop/Mute, off-by-default commentary switch, iOS cancel fix) | **Done** | Unit tests (`voice.test.ts`, incl. simulated iOS Safari sticky queue cancellation & reload staying off). Real iPhone audio not tested here. |
| **Bonus** | Full-screen broken-stumps SVG wicket overlay (3s / tap / `Escape`, reduced motion, live wickets only) | **Done** | Unit tests (`wicketOverlay.test.ts`) covering history/replay/duplicate suppression and `Escape` dismissal. |
| **Bonus** | Offline scorecard + app shell service worker (`"Offline, last updated <time>"`, never caches `POST`/auth/tokens) | **Done** | Unit tests (`offlineScorecard.test.ts`) and `next build` passed. Airplane Mode check on phone pending. |
| **Bonus** | `PROMPT.md` step 7 extras (`/pulse` health page, "Drop my network" button, AI prediction rival) | **Not done** | Out of scope / not implemented. |

## API contract summary

| Method & Path | Auth | Behavior |
| :--- | :--- | :--- |
| `GET /api/health` | Public | `{ "status": "ok" }` |
| `GET /api/matches` | Public | `{ "matches": [{ "id": "demo", "name": "Demo T20", "status": "live" }] }` |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `{ "balls": [...] }` strictly after `since`, ascending `seq`. |
| `GET /api/matches/:id/scorecard` | Public | Pure computed scorecard for the current match cycle. |
| `GET /api/matches/:id/commentary?since=<seq>` | Public | Saved commentary lines after `since`. |
| `GET /api/matches/:id/summaries` | Public | Saved innings summaries (newest first). |
| `POST /api/auth/signup` / `POST /api/auth/login` | Public (rate limited) | Returns `{ token, user }` (signup always creates `role: "fan"`). |
| `POST /api/matches/:id/simulate` | Admin | Adds one ball using the shared simulator lock (`201`). |
| `GET /api/matches/:id/predictions` | Optional Bearer | `{ openOver, myPredictions }`. |
| `POST /api/matches/:id/predictions` | Logged-in | `{ innings, over, bucket }` (`201`, `409` duplicate/locked/non-next). |
| `GET /api/matches/:id/leaderboard` | Public | `{ matchId, leaderboard: [{ rank, name, points }] }` (no emails). |
| `GET /api/matches/:id/chat?limit=50` | Public | Last 50 chat messages (oldest first). |
| `POST /api/matches/:id/chat` | Logged-in (5 / 10s) | `{ text }` (`201`, `422` blocked, `429` rate limit, `503` moderation down). |
| `POST /api/matches/:id/ask` | Logged-in (rate limited) | `{ question }` → `{ answer }` (`200`, `429`, `503` ambiguous outage). |
| `GET /api/push/public-key` | Public | `{ enabled, publicKey }`. |
| `POST` / `DELETE /api/matches/:id/push/subscribe` | Optional Bearer / Public | Saves (`201`) or removes (`200`) a Web Push subscription. |
| `WS /ws?matchId=demo&since=<seq>` | Public (origin checked) | Replays balls & commentary after `since`, then streams `ball`, `commentary`, `chat`, `summary`. Clients may send `{ type: "visibility", visible }`. |

## Free-tier AI limits (honest summary)

- **Gemini Flash-Lite (`gemini-3.5-flash-lite`, commentary & summaries):** Google adjusts free-tier quotas per project in Google AI Studio; typical Flash-Lite free-tier limits are roughly **~15 RPM**, **~250K input TPM**, and **~500 RPD**. Commentary sends 1 batched request per over only while a **visible** fan is connected; templates fill the rest.
- **Groq (`openai/gpt-oss-20b`, Ask & chat moderation):** Live probes returned **`100 RPD`** and **`8,000 TPM`**. Ask and moderation fail over to Gemini if Groq hits `429`/cooldown.
- Live quotas can change without notice — check Google AI Studio and Groq Console directly.

## Verified live load test & commentary share

- **50-client live WS load test** (`wss://krikbuzz-live-hcnu.onrender.com/ws`, `2026-12-24`): `50/50` connected (`seq > 8277`), `13` live balls (`8278..8290`), fan-out spread median **`35.91 ms`** / max **`758.52 ms`**, `10/10` reconnected after `10s` in `1625.8 ms` (`8` replayed each), **`0` missed, `0` repeated, `0` out of order**. *(Server-create-to-client delay was not measured because ball messages contain no server timestamp.)*
- **Live AI commentary share (Gemini Flash-Lite, 1 batch/over, visible fan connected):** **`23/30` balls (`76.7%`)** in the latest live test (`seq 14815..14844`, `66s`) after raising `maxOutputTokens` to `1024` and timeout to `10s` — up from **`33/60` (`55.0%`)** before the fix (`seq 14525..14584`, `130s`). Earlier Groq-only test before adding Gemini was `0/60`.

## AI usage log

### Models used inside the running app
- **Google Gemini (`gemini-3.5-flash-lite`):** default for batched over commentary (`COMMENTARY_PROVIDER=gemini`) and innings summaries (`SUMMARY_PROVIDER=gemini`); secondary fallback for Ask and chat moderation.
- **Groq (`openai/gpt-oss-20b`, `reasoning_effort: "low"`):** default for Ask intent classification (`ASK_PROVIDER=groq`) and chat moderation (`MODERATION_PROVIDER=groq`); secondary option when configured.

### AI coding tools used to build this repo (from Git history)
- **Google Antigravity (coding agent):** used across commits `608a11b` → `be28630` to implement auth/roles, cricket simulator/scorecard, predictions, fan chat moderation, AI commentary/summaries/Ask, Next.js liquid glass UI, voice input/output, wicket SVG overlay, Web Push notifications, optional Redis cluster adapter, offline scorecard service worker, automated tests, live Render verification, load testing, and docs.
- **What was checked and fixed manually/during review:**
  - Replaced shut-down Groq model `llama-3.1-8b-instant` (`404`) with `openai/gpt-oss-20b` + `reasoning_effort: "low"` and `max_completion_tokens: 512` (`69d9c49`).
  - Added `aiBudget.ts` and split Gemini/Groq free tiers after live probes showed Groq `100 RPD` starvation (`1934d5d`, `f70ee6a`, `28f2998`).
  - Raised Gemini batch `maxOutputTokens` (`450` → `1024`) and timeout (`4s` → `10s`) plus JSON fence stripping after saved-row inspection showed whole 6-ball batch failures (`e3f814d`), raising live AI commentary from `33/60` to `23/30`.
  - Fixed `web-push@4.0.0` named ESM imports (`4087eb7`) and `speechSynthesis.cancel()` / iOS Safari sticky-queue cancellation (`4ee2c2e`).
  - Fixed `web` `postcss` vulnerability via override (`0` vulnerabilities) and ran secret scans across Git history (`0` real keys).
- **Other tools used?** *(Pending confirmation from the repo owner for any tools used outside this Antigravity session.)*

## Known limitations

- Tokens are stored in `localStorage` (`HttpOnly` cookies would resist XSS better) and cannot be revoked before expiry (`12h` in production).
- Initial `GET /api/matches/demo/balls?since=0` loads full history without pagination.
- Multi-instance Redis mode (`REDIS_URL`) has **not** been tested against a real Redis server (in-memory hub test only); auth IP limits remain per instance.
- Production Render runs a single always-on instance; the old Vercel URL (`web-blush-gamma-77.vercel.app`) returns `404 DEPLOYMENT_NOT_FOUND`.
- `pg` logs a harmless future-version warning about `sslmode=require` aliasing `verify-full` with Neon's default URL.
- `seed` upserts `role = 'admin'`, so it would promote an existing fan if that email matched `ADMIN_EMAIL`.
- Real iPhone Safari audio, Home Screen push alerts, Airplane Mode offline reload, and `PROMPT.md` step 7 extras are not verified here.
