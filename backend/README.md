# Pulse Trade Backend

## Setup

1. Start the entire app from the repository root:
   ```bash
   npm run dev:all
   ```
   Or run the backend alone:
   ```bash
   cd backend && cargo run
   ```

On first startup, `.env` is copied from `.env.example` and restricted to the current user on Unix.
The backend listens at `127.0.0.1:8080`. Configure `FYERS_APP_ID`, `FYERS_SECRET_KEY`, and the
registered `FYERS_REDIRECT_URI` in this file. End users authorize at `/api/auth/fyers/login`; the
backend exchanges the code, keeps the token server-side, and persists it with its IST date for
same-day restarts. The app ID, secret, and token are never returned to the frontend.

`GET /api/health` and the initial WebSocket status event include the current mode and exact
`lastError`. Without an active live session, the backend starts the latest recorded SQLite session at
1x when available; otherwise it stays in Standby with a clear message. Replay supports 1x, 5x, 10x,
and 20x with pause, resume, restart, and stop controls. It uses rows in the local SQLite `raw_ticks`
table and does not fabricate sessions; no replay is available until the database contains recorded
ticks.

The FYERS provider resolves the nearest unexpired NIFTY futures contract from its symbol master and
uses the TBT WebSocket. The legacy Angel One instrument lookup remains, but SmartAPI login and stream
decoding are not implemented.
