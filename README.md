# Krikbuzz Live

A live T20 cricket scoreboard, prediction game, fan chat, and match Q&A app built with **Express + TypeScript + PostgreSQL (Neon)**, **WebSockets**, **Groq/Gemini AI**, and **Next.js + Tailwind CSS**.

## Live links

- **Web app:** https://web-blush-gamma-77.vercel.app *(returned `HTTP 404 DEPLOYMENT_NOT_FOUND` on last check — confirm active URL in Vercel)*
- **API:** https://krikbuzz-live-hcnu.onrender.com
- **Health check:** https://krikbuzz-live-hcnu.onrender.com/api/health
- **WebSocket:** `wss://krikbuzz-live-hcnu.onrender.com/ws`

## Features

- **Live T20 simulator:** Two fictional teams of 11 players each (**Mumbai Comets** vs **Bengaluru Pulse**), with 6 designated bowlers per team. Tracks striker, non-striker, bowler, runs off the bat, extras, dismissals, strike rotation, end-of-over swaps, wicket replacements, no consecutive overs, and a 4-over limit per bowler. Loops continuously across match cycles with a single increasing `seq` counter and resumes from the database after restarts.
- **Real-time updates:** Balls, commentary, and chat messages stream over one WebSocket (`/ws`). Ball messages are broadcast first so AI calls never delay live scores.
- **Auth & roles:** Signup and login with `bcrypt` password hashing, `HS256` JWTs with expiry, Zod validation, and IP rate limiting. New users are always created as `fan` (client-supplied roles are ignored). The `admin` account is created via a seed script.
- **Admin simulate endpoint:** `POST /api/matches/:id/simulate` uses the exact same locked code path as the background simulator so concurrent calls never produce duplicate `seq` numbers.
- **Scorecard:** `GET /api/matches/:id/scorecard` computes batting, bowling, extras, total, overs, run rate, and target for the current match cycle using one pure function (`computeScorecard`).
- **Predictions & leaderboard:** Logged-in fans predict runs for the single next open over (`"0-5"`, `"6-10"`, `"11+"`). Predictions lock on the first delivery of that over (including wides and no-balls). Scoring is atomic (`10` exact, `3` neighbouring, `0` otherwise), including extras. The leaderboard returns rank, name, and points (no emails).
- **Non-blocking AI commentary:** One line per ball generated after broadcasting the ball, fact-checked against that ball's data, saved in Postgres, and sent as `type: "commentary"`. Uses **Gemini Flash-Lite** (`COMMENTARY_PROVIDER=gemini`, default `gemini-3.5-flash-lite`) with **1 batched request per over** (`COMMENTARY_AI_BATCH_SIZE=6`), **only while at least one visible fan is connected** (hidden tabs and idle matches use instant templates). Every returned line is fact-checked independently, and any skipped/failed/rejected line logs its exact reason (no secrets) and falls back to a template.
- **AI innings summary:** When an innings ends (with a visible fan connected), uses **Gemini Flash-Lite** (`SUMMARY_PROVIDER=gemini`) to generate a short summary with exactly 3 highlights from code-computed facts (never blocking the live feed), fact-checked with template fallback, saved once per `(match_id, cycle, innings)`, returned at `GET /api/matches/:id/summaries`, and broadcast as `type: "summary"`.
- **Ask the match (with voice):** `POST /api/matches/:id/ask` defaults to **Groq** (`ASK_PROVIDER=groq`, `openai/gpt-oss-20b`), falling back to Gemini if Groq hits its limit/cooldown, and then to deterministic keyword matching for clear standard questions and obvious refusals (ambiguous questions return `503`). Every number is calculated by code from stored balls for the current match cycle. The `Ask` tab also supports `en-IN` voice input (`SpeechRecognition`), spoken answers (`speechSynthesis` with Stop/Mute), and an off-by-default "Read commentary aloud" switch that speaks only new live lines (never backlog).
- **Fan chat with moderation:** Logged-in fans send 1–300 character messages (max 5 per 10 seconds per user). Messages pass a local English/Hindi/Kannada/romanised blocklist, then AI moderation defaulting to **Groq** (`MODERATION_PROVIDER=groq`, with automatic failover to Gemini on limit/cooldown) with a 2-second timeout. Blocked messages return `422`; if both providers fail or time out, nothing is posted (`503`). Rendered as plain text.
- **Wicket push notifications:** Opt-in Web Push alerts via a service worker (`web/public/sw.js`) and VAPID keys in environment variables. Subscriptions are stored in PostgreSQL, expired (`404`/`410`) endpoints are deleted automatically, and push sending runs after ball broadcast so it never delays the live feed. On iPhone/iPad, the UI explains that the app must be added to the Home Screen first (`Share → Add to Home Screen`).
- **Offline scorecard & liquid glass UI (`web/`):** The service worker caches the app shell (`/`, `/manifest.webmanifest`, static `/_next/static/*` assets) and public read-only `GET /api/matches/:id/scorecard` responses, while never caching `POST` requests, `Authorization` headers, `/api/auth/*`, or tokens. The last scorecard snapshot is also stored in `localStorage` and shown offline with `"Offline, last updated <time>"`. Built with a deep-green liquid glass theme (with `-webkit-backdrop-filter` and solid fallbacks, no heavy blur on scrolling lists), a full-screen broken-stumps and flying-bails SVG wicket overlay (3s / tap / `Escape`, reduced-motion safe, live wickets only), and immediate `speechSynthesis.cancel()` handling on Mute/off/tab-hide/reload.
- **Optional multi-instance mode (Redis):** When `REDIS_URL` is set, instances share `ball`, `chat`, `commentary`, and `summary` events over Redis pub/sub, elect a single simulator leader via a TTL lease with safe failover, and share sliding-window rate limits for chat and ask. When `REDIS_URL` is unset, the server runs unchanged as a single instance.
- **Mobile-first UI (`web/`):** Built for 360px phones first, with semantic HTML, keyboard-accessible tabs (`Feed`, `Scorecard`, `Predict`, `Chat`, `Ask`), visible focus outlines, loading/empty/error states with Retry, and a polite screen-reader announcement for wickets and boundaries only.

## Architecture

```mermaid
flowchart LR
  User["Browser / Phone (360px+)"]
  Web["Next.js App (Vercel)"]
  Api["Express + ws Server (Render, 1 instance)"]
  Sim["Looping Simulator"]
  Db["PostgreSQL (Neon)"]
  Ai["Groq or Gemini API"]

  User --> Web
  Web -- "HTTPS REST (/api/...)" --> Api
  Web -- "WSS (/ws?matchId=demo&since=seq)" --> Api
  Sim -- "withMatchLock" --> Db
  Api -- "Queries & transactions" --> Db
  Api -- "Moderation, commentary, Ask intent" --> Ai
  Api -- "Fan-out balls, commentary, chat" --> Web
```

## Local setup

Needs **Node.js 20+** (22 recommended) and a **PostgreSQL** database (e.g. Neon or local Postgres).

```bash
# 1. Backend
cd server
cp .env.example .env      # fill in DATABASE_URL, JWT_SECRET (32+ chars), ADMIN_*, GROQ_API_KEY
npm install
npm run seed              # creates tables and seeds/updates the admin account
npm start                 # runs on http://localhost:4000

# 2. Frontend (in a second terminal)
cd web
cp .env.example .env.local
npm install
npm run dev               # runs on http://localhost:3000
```

Useful commands:

```bash
npm --prefix server run typecheck
npm --prefix server test
npm --prefix web run typecheck
npm --prefix web test
npm --prefix web run build
node server/load-test.mjs wss://krikbuzz-live-hcnu.onrender.com/ws 50
```

## Environment variables (names only)

**Backend (`server/.env` and Render):**
- `DATABASE_URL` (required, `postgres://` or `postgresql://`)
- `JWT_SECRET` (required, 32+ characters)
- `JWT_EXPIRES_IN` (default `1h`; set to `12h` in production)
- `PORT` (default `4000`)
- `CORS_ORIGIN` (exact frontend origin(s), comma-separated, no trailing slash)
- `TRUST_PROXY` (`0` locally; `1` on Render/Railway/Fly.io so each user has their own rate limit)
- `NODE_VERSION` (`22` on Render)
- `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (used by `npm run seed`)
- `COMMENTARY_PROVIDER`, `SUMMARY_PROVIDER` (default `gemini` — Flash-Lite)
- `ASK_PROVIDER`, `MODERATION_PROVIDER` (default `groq`, with cross-provider fallback to Gemini when limited)
- `GROQ_API_KEY`, `GROQ_MODEL` (default `openai/gpt-oss-20b`)
- `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-3.5-flash-lite`)
- `COMMENTARY_AI_BATCH_SIZE` (default `6`, 1 request per over)
- `COMMENTARY_AI_RPM` (default `12`), `COMMENTARY_AI_RPD` (default `450`)
- `ASK_RATE_LIMIT_MAX` (default `10` per minute per user)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (optional; enables Web Push wicket notifications, generate with `npx web-push generate-vapid-keys`)
- `REDIS_URL` (optional; enables Redis pub/sub fan-out, single-leader simulator election, and shared chat/ask rate limits across instances)

**Frontend (`web/.env.local` and Vercel):**
- `NEXT_PUBLIC_API_URL` (`https://krikbuzz-live-hcnu.onrender.com`)
- `NEXT_PUBLIC_WS_URL` (`wss://krikbuzz-live-hcnu.onrender.com/ws`)
- `NEXT_PUBLIC_MATCH_ID` (`demo`)

## Database tables

Defined in `server/src/schema.sql`:

| Table | Purpose & key columns |
| :--- | :--- |
| `balls` | `match_id`, `seq` (PK `(match_id, seq)`), `data` (`JSONB` with team/player/run/extra/wicket fields). Indexed by `(match_id, cycle, seq)`. |
| `users` | `id`, `name`, `email` (unique, enforced lowercase), `password_hash`, `role` (`'fan'` or `'admin'`, default `'fan'`). |
| `predictions` | `id`, `user_id` FK, `match_id`, `cycle`, `innings` (`1`/`2`), `over_num` (`0..19`), `bucket` (`'0-5'`/`'6-10'`/`'11+'`), `status` (`'pending'`/`'scored'`/`'void'`), `actual_runs`, `points`, `created_at`, `scored_at`. Unique `(user_id, match_id, cycle, innings, over_num)`. |
| `chat_messages` | `id`, `match_id`, `user_id` FK, `user_name`, `text` (`1..300` chars), `created_at`. Indexed by `(match_id, id DESC)`. |
| `commentary` | `match_id`, `seq` (PK `(match_id, seq)`), `line`, `source` (`'ai'`/`'template'`), `created_at`. |
| `innings_summaries` | `match_id`, `cycle`, `innings` (PK `(match_id, cycle, innings)`), `batting_team`, `bowling_team`, `summary`, `highlights` (`JSONB`), `source` (`'ai'`/`'template'`), `created_at`. |
| `push_subscriptions` | `id`, `match_id`, `user_id` FK (`ON DELETE SET NULL`), `endpoint` (unique), `p256dh`, `auth`, `created_at`. |

If your database had old demo balls saved before player names were added, the app still runs without crashing. To start fresh with player names on every ball, run `DELETE FROM balls WHERE match_id = 'demo';` once in Postgres.

## API contract

| Method & Path | Auth | Behavior |
| :--- | :--- | :--- |
| `GET /api/health` | Public | `{ "status": "ok" }` |
| `GET /api/matches` | Public | `{ "matches": [{ "id": "demo", "name": "Demo T20", "status": "live" }] }` |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `{ "balls": [...] }` strictly after `since`, ordered by `seq`. |
| `GET /api/matches/:id/scorecard` | Public | Full scorecard for the current match cycle (`batting`, `bowling`, `extras`, `total`, `wickets`, `overs`, `runRate`, `target`, `innings[]`). |
| `GET /api/matches/:id/commentary?since=<seq>` | Public | `{ "commentary": [...] }` saved commentary lines after `since`. |
| `GET /api/matches/:id/summaries` | Public | `{ "matchId": "...", "summaries": [...] }` saved innings summaries (newest first). |
| `GET /api/push/public-key` | Public | `{ "enabled": true/false, "publicKey": "..." \| null }`. |
| `POST /api/matches/:id/push/subscribe` | Optional Bearer | Saves Web Push subscription (`201`). `400` invalid endpoint/keys, `503` if VAPID keys are not set. |
| `DELETE /api/matches/:id/push/subscribe` | Public | Removes a Web Push subscription by `{ endpoint }` (`200`). |
| `POST /api/auth/signup` | Public (rate limited) | `{ email, password, name }` → `201 { token, user }` (always `role: "fan"`). `400` bad input, `409` duplicate email, `429` rate limit. |
| `POST /api/auth/login` | Public (rate limited) | `{ email, password }` → `200 { token, user }`. `400` bad input, `401` wrong credentials, `429` rate limit. |
| `POST /api/matches/:id/simulate` | Admin | Adds one ball using the shared simulator lock → `201 { ball }`. `401` unauthenticated, `403` fan, `400` invalid match ID. |
| `GET /api/matches/:id/predictions` | Optional Bearer | `{ openOver, myPredictions }` (`myPredictions` is populated when logged in). |
| `POST /api/matches/:id/predictions` | Logged-in | `{ innings, over, bucket }` → `201 { prediction }`. `400` bad input, `401` unauthenticated, `409` duplicate, locked, or non-next over. |
| `GET /api/matches/:id/leaderboard` | Public | `{ matchId, leaderboard: [{ rank, name, points }] }` (tie-aware ranks, no emails). |
| `GET /api/matches/:id/chat?limit=50` | Public | `{ messages }` (last 50 messages, oldest first). |
| `POST /api/matches/:id/chat` | Logged-in (5 / 10s) | `{ text }` → `201 { message }`. `400` bad input, `401` unauthenticated, `422` blocked, `429` rate limit, `503` moderation unavailable. |
| `POST /api/matches/:id/ask` | Logged-in (rate limited) | `{ question }` → `200 { answer }`. `400` bad input, `401` unauthenticated, `429` rate limit, `503` classifier unavailable. |
| `WS /ws?matchId=demo&since=<seq>` | Public (origin checked) | Replays balls and saved commentary after `since`, then streams live `type: "ball"`, `type: "commentary"`, `type: "chat"`, and `type: "summary"` frames. |

### Over numbering & prediction rules

- `over` is **0-indexed**: `over: 0` is the 1st over (`0.1`–`0.6`), and `over: 19` is the 20th over (`19.1`–`19.6`).
- Only the single next open over can be predicted. An over locks as soon as its first delivery is bowled (including a wide or no-ball).
- Both `simulateBall` and `POST /api/matches/:id/predictions` acquire the same per-match lock and Postgres `pg_advisory_xact_lock`, so a prediction cannot slip in while the first ball is being saved.
- If an innings ends mid-over, that partial over is scored with the runs made so far. Any higher unstarted overs in that innings are marked `void` (`0 pts`).
- Scoring runs with `WHERE status = 'pending'`, and startup runs an idempotent catch-up sweep, so points are never awarded twice.

### Cricket rules & simplifications

Modeled: 11 players and 6 bowlers per team, strike swap on odd running runs and at the end of an over, new batter replaces dismissed striker (with end-of-over swap on ball 6), no consecutive overs per bowler, max 4 overs per bowler, wides and no-balls excluded from legal balls (wides also excluded from batter balls faced; both charged to extras and the bowler).

Simplifications: no free hits after no-balls, no run-outs/stumpings/hit-wickets (only `bowled`, `caught`, `lbw`), no crossing before a catch, no byes/leg-byes, no fielder attribution on catches, and no maidens.

## How reconnect works

1. On load, the frontend calls `GET /api/matches/demo/balls?since=0` first and records `lastSeq`.
2. It then opens `/ws?matchId=demo&since=<lastSeq>`. On the server, the socket is registered **before** reading history, buffering any live balls that arrive mid-query so no ball falls in the gap.
3. On disconnect, the client switches to `Reconnecting` (or `Offline` if the browser reports offline) and retries with exponential backoff plus random jitter (`1s, 2s, 4s...` capped at `30s`, plus up to `1s` random delay), sending the latest `lastSeq`.
4. Incoming balls are deduplicated by `seq` (`mergeBalls`). After reconnecting, the UI shows how many missed balls arrived.
5. On every open and reconnect, the client also reloads saved commentary and the last 50 chat messages, and refreshes scorecard, predictions, and leaderboard as new balls arrive.

## How AI is stopped from inventing numbers (and its limits)

- **Commentary:** The prompt gives the model only that single ball's JSON facts. Before saving or broadcasting, `factCheckCommentary()` verifies that every number in the output matches a fact from that ball, no uninvolved player name appears, wicket claims match `ball.wicket`, and four/six claims match `runsOffBat`. Any failure, timeout (2s), rate limit, or API error falls back to `templateCommentary()`.
- **Ask the match:** The LLM never writes SQL, never calculates numbers, and never writes the final answer text. It only returns JSON matching a strict Zod schema of 11 query types (`score`, `run_rate`, `top_scorer`, `best_bowler`, `player_stats`, `extras`, `wickets`, `boundaries`, `last_over`, `target`, `required_rate`) or `unsupported`, plus optional `player` and `innings`. User input is wrapped as JSON data so prompt instructions are ignored. Pure code (`answerMatchQuestion` + `computeScorecard`) computes all numbers and fills a template, explicitly stating match cycle and innings, handling ties, and refusing unknown players, predictions, and opinions.
- **Chat moderation:** Runs a local blocklist first (English, Hindi, Kannada, and romanised abuse), then calls the AI model with the message wrapped as JSON data and a 2-second timeout. If the model fails or times out, it fails closed (`503`).
- **Limits:**
  - The commentary fact-checker cannot verify every creative wording nuance (for example, saying "hits down the ground" vs "through the covers").
  - The intent classifier can occasionally misclassify an ambiguous question or return `unsupported` on unusual phrasing.
  - Free-tier Groq rate limits can still cause brief bursts of `429` fallbacks to template commentary (which are logged safely as HTTP status, error code, and elapsed time — never keys or user text).
  - The local blocklist only covers clear unambiguous terms; subtle slang or new spellings rely on the AI model.

## Free-tier AI limits (honest summary)

- **Gemini Flash-Lite (`gemini-3.5-flash-lite`, commentary & summaries):** Google adjusts free-tier quotas per project in Google AI Studio; typical Flash-Lite free-tier limits are roughly **~15 RPM**, **~250K input TPM**, and **~500 RPD** (project-level, shared across keys in the same project). With 1 batched request per over (~12s/over), continuous watching would burn ~500 RPD in under ~2 hours — which is why commentary and summaries only call Gemini while a **visible** fan is connected and fall back cleanly to templates once capped.
- **Groq (`openai/gpt-oss-20b`, Ask & chat moderation):** Live probes on our key returned **`100 RPD`** (`x-ratelimit-limit-requests: 100`) and **`8,000 TPM`** (`x-ratelimit-limit-tokens: 8000`). Keeping commentary off Groq protects that daily budget for Ask and chat moderation, and both Ask and moderation automatically try Gemini if Groq hits `429`/cooldown.
- **Always check your live quotas** directly in Google AI Studio and the Groq Console, because free-tier numbers can change without notice.

## Live load test results

Latest run against `wss://krikbuzz-live-hcnu.onrender.com/ws` with `node server/load-test.mjs wss://krikbuzz-live-hcnu.onrender.com/ws 50` (2026-12-24):

- **Clients:** `50/50` connected strictly after `seq=8277` (history excluded).
- **New live balls observed:** `13` (`8278..8290`).
- **First-to-last client fan-out spread (all 50 clients, 5 balls):** median `35.91 ms`, p95/max **`758.52 ms`**.
- **During reconnect window (40 continuous clients, 8 balls):** median `66.10 ms`, max `433.26 ms`.
- **Reconnect check:** `10` clients disconnected for `10s` at `seq=8282`, reconnected in `1625.8 ms`, recovered `8` missed balls each.
- **Integrity across all 50 clients:** **`0` missed, `0` repeated, `0` out of order**.
- **HTTP probe reference:** `/api/health` `minRTT = 90.4 ms`, HTTP `Date` clock offset `-858 ms` (`±500 ms` resolution).
- **Verdict:** **`PASS`** (`max = 758.52 ms <= 1000 ms`).
- **Live AI commentary share (Gemini Flash-Lite, 1 batched request per over, visible fan connected):** Reached **`23/30` balls (`76.7%`)** in the latest live test (`seq 14815..14844`, `66s`) after raising `maxOutputTokens` to `1024` and timeout to `10s` — up from **`33/60` (`55.0%`)** before the fix (`seq 14525..14584`, `130s`). Templates fill the rest, and free-tier limits apply. (Earlier single-provider Groq-only test before adding Gemini was `0/60`.)
- **What was not measured:** **Server-to-client delay from ball creation was not measured** because ball messages do not include a server creation timestamp (and the message contract was kept unchanged). All 50 clients ran from one laptop on one network path.

## What breaks first at 100,000 fans (and how to fix it)

1. **Single-node WebSocket memory & fan-out loop (breaks first):** One Node process holding 100,000 open TLS sockets exhausts RAM, file descriptors, and event-loop CPU while looping `for (const c of clients.values())` on every ball and chat message.
   - *Fix:* Run horizontally scaled WebSocket gateway nodes behind a load balancer, connected via **Redis Pub/Sub** (or Kafka/NATS) so the simulator publishes once and each gateway fans out only to its local sockets.
2. **Reconnect storm & `GET /api/matches/:id/balls?since=0`:** After a brief hiccup, tens of thousands of clients reconnecting at once hammer Postgres with `SELECT data FROM balls ...` (which grows across match cycles).
   - *Fix:* Add a `?limit=` / recent-window API, cache recent balls and scorecards in **Redis / CDN**, archive completed match cycles out of the hot table, and keep jittered exponential backoff (already implemented on the client).
3. **Database connection pool & advisory lock contention:** `pg.Pool` defaults to 10 connections per process, so concurrent predictions, chat saves, and replays saturate the pool quickly.
   - *Fix:* Use **PgBouncer / Neon pooled connections** with read replicas for scorecard/history/leaderboard reads, and keep the single simulator writer isolated on a dedicated primary connection.
4. **In-memory rate limiters & stateless auth:** `express-rate-limit` and the chat/ask sliding windows live in Node RAM, so they don't share state across multiple instances.
   - *Fix:* Move rate-limit counters to **Redis**.
5. **AI provider rate limits:** Synchronous AI moderation and Ask calls hit provider RPM limits fast at crowd scale.
   - *Fix:* Add tiered/paid LLM capacity, stricter local pre-filtering, caching for common Ask intents, and a queue for background commentary.

## Known limitations

- Tokens are stored in `localStorage` in the browser (convenient for this demo; `HttpOnly` cookies would be stronger against XSS).
- JWTs are stateless until expiry (`12h` in production), so demoting or deleting a user in Postgres does not revoke an active token immediately.
- Initial `GET /api/matches/demo/balls?since=0` loads full history and the Feed tab renders all loaded balls without pagination yet (slow after very long match runs).
- **Multi-instance Redis test scope:** When `REDIS_URL` is set, the server connects to Redis via `redis` (`server/src/cluster.ts`) for pub/sub fan-out, leader lease election/failover, and shared chat/ask rate limits. Because no local `redis-server` was installed, two-instance behaviour was tested with **two real local Express+WebSocket instances over an in-memory cluster hub (`createInMemoryClusterHub`)** — it has **not** yet been tested against a real Redis server. Auth (`express-rate-limit`) remains in memory per instance.
- Without `REDIS_URL`, rate limits are stored in memory per instance and reset on restart.
- Wicket push notifications require `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` to be configured on the server; without them, `/api/push/public-key` returns `enabled: false` and subscribe returns `503`.
- The `seed` script upserts with `role = 'admin'`, so it would promote a pre-existing fan account if that email matched `ADMIN_EMAIL`.
- The production Render service currently runs on a single instance and depends on an always-on plan to keep the simulator loop running without sleeping.
- `pg` logs a harmless future-version warning about `sslmode=require` aliasing `verify-full` with Neon's default URL.
- Extras from `PROMPT.md` step 7 (`/pulse` health page, "Drop my network" button, AI prediction rival) are not implemented.
