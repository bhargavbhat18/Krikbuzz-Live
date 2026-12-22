# Krikbuzz Live (starter)

Needs Node 20+ and PostgreSQL (create a database named krikbuzz).

    cd server
    cp .env.example .env   # set DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
    npm install
    npm run seed           # create/update the admin user
    npm test
    npm start
    node load-test.mjs     # in a second terminal

Done: health, matches, balls replay, WebSocket, looping simulator, 50-client check (order, latency, reconnect), auth & roles (signup/login with bcrypt + JWT, rate limiting, admin-only simulate), fictional teams with player stats, scorecard API (`GET /api/matches/:id/scorecard`), predictions & live leaderboard, and Next.js mobile UI.
Not done: chat, AI, `/pulse` extras. See PROMPT.md.

## Predictions & Over Numbering

- **Over numbering is 0-indexed** to match the ball feed: `over: 0` is the 1st over (`0.1`–`0.6`), `over: 1` is the 2nd over (`1.1`–`1.6`), and `over: 19` is the 20th/final over (`19.1`–`19.6`).
- Only the single **next open over** can be predicted via `POST /api/matches/:id/predictions` `{ innings, over, bucket }`.
- Buckets are `"0-5"`, `"6-10"`, and `"11+"`.
- An over locks as soon as its first delivery is bowled, including a wide or no-ball.
- The server determines `cycle` and checks locking inside the same match lock and Postgres advisory transaction lock (`pg_advisory_xact_lock`) as `simulateBall`, so a prediction cannot slip in while the first ball is being saved.
- Uniqueness per `(user_id, match_id, cycle, innings, over_num)` is enforced by a DB `UNIQUE` constraint. Duplicates and locked/non-next overs return `409`.
- Scoring runs atomically (`WHERE status = 'pending'`) so points can never be awarded twice, even after restarts: **10 pts** exact bucket, **3 pts** neighbouring bucket, **0 pts** otherwise, counting all runs in the over including extras.
- If an innings ends mid-over, that partial over is scored with runs made so far. Any unstarted higher overs in that innings are marked `void` (`0 pts`).
- `GET /api/matches/:id/leaderboard` returns `{ rank, name, points }` with tie-aware ranks and **never exposes emails**.

## Match Simulation Rules & Simplifications

Teams: **Mumbai Comets** vs **Bengaluru Pulse** (11 fictional players each, 6 designated bowlers per team).

What is modeled:
- Every ball records `battingTeam`, `bowlingTeam`, `striker`, `nonStriker`, `bowler`, `runsOffBat`, `extraRuns`, `extraType` (`wide` | `noball` | `null`), `dismissalType` (`bowled` | `caught` | `lbw` | `null`), and `playerOut` (alongside all original fields: `type`, `seq`, `cycle`, `innings`, `legalBalls`, `runs`, `wickets`, `target`, `extra`, `wicket`, `over`, `ball`, `runRate`).
- Strike swaps on odd running runs (e.g., 1 or 3 off the bat) and at the end of every completed over.
- On a wicket, the next batter in the lineup replaces the dismissed batter (at the striker's end; if it happens on the last ball of an over, the end-of-over swap puts the existing non-striker on strike for the new over).
- Bowlers cannot bowl two consecutive overs and are capped at 4 overs (24 legal balls) per innings.
- Wides and no-balls add extra runs and are charged to the bowler, but do **not** count as legal balls. Wides do not count as balls faced by the batter; no-balls do.
- `GET /api/matches/:id/scorecard` computes batting, bowling, extras, total, overs, run rate, and target for the current match cycle using a single pure function (`computeScorecard`).
- On server restart, the simulator resumes from the latest cycle's stored balls while `seq` keeps increasing across innings and match loops.

Simplifications:
- No free hits after no-balls.
- No run-outs, stumpings, or hit-wickets (only `bowled`, `caught`, and `lbw`, always dismissing the striker).
- No batters crossing before a catch.
- No byes or leg-byes (only `wide` and `noball` extras).
- Standard simulated wides and no-balls add 1 extra run with 0 runs off the bat (though `apply` and `computeScorecard` handle extra runs and runs off the bat on no-balls if supplied).
- No fielder attribution on catches.
- No maidens tracked on bowling figures.

## Clearing old demo balls

If your PostgreSQL database already contains legacy balls saved before player names were added, the server will still load and compute scorecards without crashing. To start cleanly with full player names and stats, clear the demo match once:

    DELETE FROM balls WHERE match_id = 'demo';
