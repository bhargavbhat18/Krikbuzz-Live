# Krikbuzz Live — Architecture

This document explains how Krikbuzz Live actually works in code today. It uses simple English and only describes features that exist in this repository.

## System Diagram

```mermaid
flowchart LR
  Fan["Fan Browser / Phone (360px+)"]
  SW["Service Worker (sw.js)"]
  Web["Next.js Web App (web/)"]
  API["Express + WebSocket Server (server/)"]
  Sim["Looping Match Simulator"]
  DB["PostgreSQL (Neon)"]
  Redis["Redis Pub/Sub & Locks (optional, REDIS_URL)"]
  Gemini["Gemini API (gemini-3.5-flash-lite)"]
  Groq["Groq API (openai/gpt-oss-20b)"]
  Push["Web Push Service (VAPID)"]

  Fan --> Web
  Fan --- SW
  SW -- "App shell & public scorecard cache" --> Fan
  Web -- "HTTPS REST (/api/...)" --> API
  Web -- "WSS (/ws?matchId=demo&since=seq)" --> API
  Sim -- "withMatchLock + pg_advisory_xact_lock" --> DB
  API -- "Queries & transactions" --> DB
  API -- "Optional fan-out, leader lease, rate limits" --> Redis
  API -- "Commentary (1/over) & summaries (visible fans)" --> Gemini
  API -- "Ask intent & chat moderation (failover to Gemini)" --> Groq
  API -- "Wicket alerts after ball broadcast" --> Push
  Push --> SW
```

## Request & Event Flow

1. **Ball delivery (never blocked):** The simulator takes a per-match lock (`withMatchLock` + Postgres `pg_advisory_xact_lock`), computes the next ball, saves it in `balls`, scores any pending predictions for completed overs inside the transaction, and **immediately broadcasts the ball** over WebSocket.
2. **Side effects after broadcast:** Commentary batching, innings summaries, and wicket push notifications run **after** the ball is sent. A slow AI or push provider cannot delay live scores.
3. **Visible-fan gating:** Connected browsers send `{ "type": "visibility", "visible": true | false }` when tab visibility changes. Gemini commentary batches (1 request per over) and innings summaries only run while at least one visible fan is connected; otherwise instant templates are saved and logged with `reason=no_visible_fans`.
4. **Chat & Ask:** Chat checks a local English/Hindi/Kannada/romanised blocklist first, then calls Groq (failing over to Gemini if Groq is limited/cooling down) with a 2-second timeout. Blocked messages return `422`; outages return `503` (never posted unmoderated). Ask uses Groq (failing over to Gemini), then deterministic keyword matching for clear questions/refusals. All numbers are computed by code from stored balls.

## Data Model

Defined in [server/src/schema.sql](server/src/schema.sql).

| Table | Primary Key | Foreign Keys / Unique Constraints | Key Columns & Checks |
| :--- | :--- | :--- | :--- |
| `balls` | `(match_id, seq)` | Indexed on `(match_id, COALESCE((data->>'cycle')::int, 1), seq)` | `data JSONB` storing team, striker, non-striker, bowler, runs off bat, extras, dismissal, cycle, innings, over, legal balls. |
| `users` | `id` (`SERIAL`) | `email UNIQUE` | `CHECK (email = lower(email))`, `password_hash`, `role` (`'fan'` or `'admin'`, default `'fan'`). |
| `predictions` | `id` (`SERIAL`) | `user_id` FK → `users(id) ON DELETE CASCADE`; `UNIQUE (user_id, match_id, cycle, innings, over_num)` | `innings IN (1, 2)`, `over_num` `0..19` (0-indexed), `bucket IN ('0-5','6-10','11+')`, `status IN ('pending','scored','void')`, `actual_runs`, `points`, `created_at`, `scored_at`. Indexed on `(match_id, status, cycle, innings, over_num)`. |
| `chat_messages` | `id` (`SERIAL`) | `user_id` FK → `users(id) ON DELETE CASCADE` | `user_name`, `text` (`1..300` chars), `created_at`. Indexed on `(match_id, id DESC)`. |
| `commentary` | `(match_id, seq)` | — | `line`, `source IN ('ai','template')`, `created_at`. |
| `innings_summaries` | `(match_id, cycle, innings)` | — | `innings IN (1, 2)`, `batting_team`, `bowling_team`, `summary`, `highlights JSONB` (3 strings), `source IN ('ai','template')`, `created_at`. |
| `push_subscriptions` | `id` (`SERIAL`) | `user_id` FK → `users(id) ON DELETE SET NULL`; `endpoint UNIQUE` | `match_id`, `p256dh`, `auth`, `created_at`. Indexed on `match_id`. Expired `404`/`410` rows are deleted on send. |

## Key Trade-offs

| Area | Decision | Trade-off |
| :--- | :--- | :--- |
| **Simulator** | Runs inside the backend loop with Postgres `pg_advisory_xact_lock`, resuming from the latest stored ball on restart. | Simple to run and keeps `seq` monotonic across match loops, but ties one always-on server process to the simulation loop. |
| **Single instance (default)** | Production Render runs a single instance with no Redis required. | Minimal cost and setup; one process is a single point of failure and limits total open WebSocket connections. |
| **Optional Redis (`REDIS_URL`)** | `server/src/cluster.ts` enables Redis pub/sub (`ball`, `chat`, `commentary`, `summary`), leader lease election (`SET NX PX` + Lua renew/release), and shared sliding-window chat/ask rate limits **only when `REDIS_URL` is set**. | Scales beyond one node without changing single-instance mode. **Honest test scope:** tested locally with two Express+WS instances over an in-memory cluster hub (`createInMemoryClusterHub`), **not** yet against a real Redis server. Auth IP limits (`express-rate-limit`) remain in memory per instance. |
| **Free-tier AI quota** | Split across two free providers: Gemini Flash-Lite (`gemini-3.5-flash-lite`) for 1 batched commentary request per over and innings summaries; Groq (`openai/gpt-oss-20b`) for Ask and chat moderation with automatic cross-provider failover. | Keeps running at zero AI cost, but free-tier quotas cap live AI commentary share (`23/30` in the latest live test) and can change without notice. |
| **Template fallback** | Commentary and summaries always fall back to deterministic templates if AI is disabled, no visible fan is connected, a batch fails/times out, or a fact check rejects a line. | Live updates never stall and users never see invented stats, at the cost of plainer text during fallback batches. |
| **Login token storage** | JWTs (`HS256`, `12h` in production) are stored in browser `localStorage` and sent as `Authorization: Bearer ...`. | Simple across separate Vercel/Render origins with no cookie/CSRF setup, but weaker against XSS than `HttpOnly` cookies, and tokens cannot be revoked early before expiry. |
| **Offline scorecard** | Service worker caches app shell and public `GET /api/matches/:id/scorecard`; last scorecard snapshot is also saved in `localStorage`. Never caches `POST`, `Authorization`, `/api/auth/*`, or tokens. | Shows `"Offline, last updated <time>"` on reload offline, while keeping auth and private actions strictly network-only. |

## How Reconnect Works

1. The browser loads `GET /api/matches/demo/balls?since=0` first and records `lastSeq`.
2. It opens `/ws?matchId=demo&since=<lastSeq>`. The server registers the client in memory **before** querying history, buffering any live balls that arrive mid-query so nothing falls in the gap.
3. On disconnect, the client switches to `Reconnecting` (or `Offline` if the browser reports offline) and retries with exponential backoff plus random jitter (`1s, 2s, 4s...` capped at `30s`, plus up to `1s` jitter), sending its latest `lastSeq`.
4. Duplicate `seq` numbers are ignored (`mergeBalls`). After reconnect, the client shows how many missed balls arrived and reloads commentary, the last 50 chat messages, summaries, scorecard, predictions, and leaderboard.
5. Replayed and historical wickets never trigger the full-screen wicket overlay (`WicketOverlayTracker` suppresses history, reconnect catch-up, and duplicate `seq` numbers).

## How Invented Stats Are Stopped

- **Commentary (`factCheckCommentary`):** Every numeric token must match that ball's facts (`over`, `ball`, `runsOffBat`, `extraRuns`, `runs`, `wickets`, `legalBalls`, `runRate`, `target`, `over.ball`). Every mentioned player must be involved in that ball. Wicket and 4/6 claims must match the actual delivery. Batches use `maxOutputTokens: 1024`, `timeoutMs: 10000`, and strip optional JSON code fences before parsing; any failing or missing line becomes a template.
- **Innings summaries (`factCheckInningsSummary`):** Code computes all facts (`computeInningsFacts`). AI only words a short summary and exactly 3 highlights. Every number and player name is verified against those facts before saving.
- **Ask the match (`answerMatchQuestion`):** AI never writes SQL, never calculates numbers, and never writes the final sentence. It only returns JSON matching a strict Zod schema of 11 query types (`score`, `run_rate`, `top_scorer`, `best_bowler`, `player_stats`, `extras`, `wickets`, `boundaries`, `last_over`, `target`, `required_rate`) or `unsupported`, plus optional `player` and `innings`. User input is wrapped as JSON data to ignore embedded instructions. Pure code computes every figure from stored balls and fills a template (handling ties, no data, unknown players, and refusals).
- **Chat moderation:** Local blocklist runs first, then AI receives the message wrapped as JSON data with a 2-second timeout. Fails closed (`503`) if both providers fail.

## What Breaks First at 100,000 Fans

1. **Single-node WebSocket memory & fan-out loop (breaks first):** One Node process holding 100,000 TLS sockets exhausts RAM, file descriptors, and event-loop CPU while iterating over every connected client on each ball and chat message.
   - *Fix:* Run multiple WebSocket gateway instances behind a load balancer using Redis Pub/Sub (or Kafka/NATS) so the simulator publishes once and each gateway only fans out to its local sockets.
2. **Reconnect storms & full-history `GET /api/matches/:id/balls?since=0`:** Tens of thousands of fans reconnecting together hit Postgres with growing match-history queries.
   - *Fix:* Add a bounded `?limit=` recent-window endpoint, cache recent balls and scorecards in Redis/CDN, archive completed match cycles, and keep jittered exponential backoff (already implemented on the client).
3. **Database pool & advisory lock contention:** `pg.Pool` defaults to 10 connections per process, saturating quickly under concurrent predictions, chats, and replays.
   - *Fix:* Use pooled connections (PgBouncer/Neon pooler), read replicas for reads, and isolate the simulator writer on the primary.
4. **In-memory auth rate limits:** `express-rate-limit` is per process today (chat/ask limits already switch to Redis when `REDIS_URL` is set).
   - *Fix:* Move auth rate limits to Redis too.
5. **Free-tier AI quotas:** Synchronous Ask and moderation calls hit RPM/RPD limits fast at crowd scale.
   - *Fix:* Upgrade to paid LLM capacity, strengthen local pre-filtering, cache common Ask intents, and keep background commentary batched/queued.
