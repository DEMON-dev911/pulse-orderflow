# Pulse Trade

Pulse Trade is a React/Vite order-flow terminal with a local Rust/Axum market-data backend.

## Run locally

```bash
npm install
npm run dev:all
```

The frontend is served at `http://localhost:3000`; the backend listens at `http://127.0.0.1:8080`.
On first startup the backend creates `backend/.env` from `backend/.env.example`. A server owner must
set `FYERS_APP_ID`, `FYERS_SECRET_KEY`, and the registered `FYERS_REDIRECT_URI` in that file. End users
connect with the **Connect FYERS** button; app secrets and access tokens never enter the browser.

`GET /api/health` reports the backend and feed state. Empty charts show the backend's diagnostic
message instead of synthetic market values. When no live session is active, the backend starts the
latest recorded SQLite session at 1x when one is available; otherwise the terminal stays in Standby.
Replay choices and speed controls are available from Feed Settings.
