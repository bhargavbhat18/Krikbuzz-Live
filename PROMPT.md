# Build prompt (give this to your AI coding tool with this folder and the problem statement)

You are extending Krikbuzz Live. The server folder has a simulator, Postgres storage, a balls API and WebSocket replay.
Deadline: 26 December 2026. Follow the problem statement's API contract exactly.

Build one step at a time, with tests, and stop after each so I can review and commit:
1. Signup/login (bcrypt, JWT), fan and admin roles, GET /api/matches/:id/balls unchanged, admin-only POST simulate.
2. Batter and bowler names, strike rotation, extras detail, full scorecard.
3. Next.js + Tailwind mobile UI: scoreboard, feed, reconnect with last seq; loading, empty and error states; accessibility.
4. Predictions (buckets 0-5, 6-10, 11+; lock at over start; unique per user, cycle, innings, over; 10 exact, 3 adjacent) and leaderboard.
5. Chat over WebSocket, 5 messages per 10 seconds, LLM moderation returning 422.
6. Groq or Gemini: non-blocking commentary; "Ask the match" where code computes all numbers from the database and unsupported questions are refused. Reject AI text that fails a fact check.
7. Extras: /pulse health page, "Drop my network" button, AI prediction rival.
8. README with setup, design, and what breaks first at 100,000 fans. Deploy on a host that does not sleep.
