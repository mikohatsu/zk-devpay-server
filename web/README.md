# zk-DevPay Web Platform

React SPA + Express BFF that turns the core verification/settlement API into a
freelance marketplace. See [docs/WEB_PLATFORM_DESIGN.md](../docs/WEB_PLATFORM_DESIGN.md).

## Layout

| Package | Port | Role |
|---------|------|------|
| `web/backend` | 8081 | Auth, jobs, escrow, client sync, settle orchestration |
| `web/frontend` | 5173 | Catppuccin Mocha React UI (Vite proxies `/api` → 8081) |
| Core API (`src/` at repo root) | 8080 | Session keys, E2EE logs, V1/V2 verify, Solana payout |

## Local development

Full stack order is documented in the [root README](../README.md#local-development-full-stack). Short version for this folder:

### Prerequisites

1. Firestore emulator: `gcloud emulators firestore start --host-port=127.0.0.1:8686`
2. Core API at repo root: `npm run dev` (port 8080) with `LOCAL_SECRETS_DIR` + emulator host
3. Node.js 20+

### Backend (BFF)

```bash
cd web/backend
cp .env.example .env
npm install
npm run dev
```

Important `.env` knobs:

| Variable | Local value |
|----------|-------------|
| `WEB_PORT` | `8081` |
| `FIRESTORE_EMULATOR_HOST` | `127.0.0.1:8686` |
| `CORE_API_URL` | `http://localhost:8080` |
| `EMPLOYER_API_KEY` | same as core `EMPLOYER_API_KEY` |
| `PAYMENTS_MOCK` | `true` (escrow without chain) |

Health: http://localhost:8081/health

### Frontend

```bash
cd web/frontend
npm install
npm run dev
```

Open http://localhost:5173 — sign up as employer or developer.

### Demo flow

1. Employer: sign up → Post job → Create escrow → **Confirm without chain**.
2. Developer: sign up (set wallet) → Accept → My Page device code → link [zk-devpay-client](https://github.com/mikohatsu/zk-devpay-client) → Start work → Submit.
3. Submit triggers core `settle` when `GITHUB_TOKEN` + verifier are configured.

Smoke script (auth + job + mock escrow, no AI) from **repo root**:

```bash
node scripts/web-e2e.mjs
```
