# zk-DevPay Web Platform

React SPA + Express BFF that turns the core verification/settlement API into a
freelance marketplace. See [docs/WEB_PLATFORM_DESIGN.md](../docs/WEB_PLATFORM_DESIGN.md).

## Layout

| Package | Port | Role |
|---------|------|------|
| `web/backend` | 8081 | Auth, jobs, escrow, client sync, settle orchestration |
| `web/frontend` | 5173 | Catppuccin Mocha React UI (Vite proxies `/api` → 8081) |
| Core API (`src/`) | 8080 | Session keys, E2EE logs, V1/V2 verify, Solana payout |

## Prerequisites

1. Firestore emulator on `127.0.0.1:8686` (same as core).
2. Core API running (`npm run dev` at repo root) with `LOCAL_SECRETS_DIR`.
3. Node.js 20+.

## Backend

```bash
cd web/backend
cp .env.example .env
npm install
npm run dev
```

`PAYMENTS_MOCK=true` lets employers confirm escrow without an on-chain transfer.

## Frontend

```bash
cd web/frontend
npm install
npm run dev
```

Open http://localhost:5173 — sign up as employer or developer.

## Demo flow

1. Employer: sign up → Post job → Create escrow → **Confirm without chain**.
2. Developer: sign up (set wallet) → Accept job → My Page → device code → link client → Start work → Submit.
3. Submit triggers core `settle` (needs `GITHUB_TOKEN` + verifier for a real score).

Smoke script (auth + job + mock escrow, no AI):

```bash
node scripts/web-e2e.mjs
```

(from repo root, with core + web backend + emulator up)
