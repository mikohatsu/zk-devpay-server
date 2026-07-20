# zk-DevPay Verification Server (Module 2)

AI-powered privacy-preserving verification and automated settlement gateway.

This repository contains Module 2 (Verification and Settlement Cloud) of the zk-DevPay system. It is a GCP-native backend that manages developer sessions, automates RSA key vending for end-to-end encryption (E2EE), decrypts developer prompts in volatile memory at settlement time, delegates AI alignment checks to the external [zk-devpay-verifier](../zk-devpay-verifier) service, and orchestrates automated Solana Devnet USDC settlement or manual employer escalation via Slack.

---

## Related repositories

| Repository | Role |
|------------|------|
| **zk-devpay-server** (this repo) | Session management, encryption, GitHub diff fetch, settlement orchestration, Slack alerts |
| **[zk-devpay-verifier](https://github.com/mikohatsu/zk-devpay-verifier)** | Gemini AI alignment scoring — Cloud Run service (V1) or one-shot TEE workload (V2) |
| **[zk-devpay-client](https://github.com/mikohatsu/zk-devpay-client)** | Local PyQt bridge (status sync + optional Basic metering gateway) |
| **web/** (this repo) | Marketplace React SPA + BFF — see [web/README.md](web/README.md) |

---

## Verifier modes (V1 / V2 switch)

The AI verifier can run in two modes, switched purely by the `VERIFIER_MODE`
environment variable — no code changes:

| | V1 `VERIFIER_MODE=http` | V2 `VERIFIER_MODE=tee` |
|---|---|---|
| Verifier runtime | zk-devpay-verifier on Cloud Run | One-shot **Confidential Space VM** (AMD SEV TEE) per settle request |
| Prompt decryption | Server memory | **Inside the TEE only** — the server never sees plaintext |
| `POST /api/session/settle` | Synchronous final result | Returns `processing`; poll `GET /api/session/:sessionId` |
| VM lifecycle | Always-on service | Boot → verify → result callback → VM deleted |

Key switch points in code (all documented with `V1`/`V2` comments):

- `src/config.ts` — `VERIFIER_MODE` and `TEE_*` variables
- `src/services/verifier.service.ts` — dispatcher (the single branch point)
- `src/services/verifier.http.ts` — V1 backend
- `src/services/verifier.tee.ts` — V2 backend (Confidential VM create/delete)
- `src/routes/internal.routes.ts` — V2 job pull + result callback endpoints
- `zk-devpay-verifier` `RUN_MODE=server|job` — same image serves both modes

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the V2 setup and the
attestation-based hardening plan (Workload Identity Pool pinning the verifier
image digest so session keys are released only to a genuine TEE).

---

## Architecture Blueprint

The diagram below shows the V1 (`VERIFIER_MODE=http`) flow. In V2 the
"Retrieve private key / Decrypt" steps move inside the Confidential Space
TEE and the settle response becomes asynchronous (see the table above).

```mermaid
sequenceDiagram
    autonumber
    actor Developer as Developer (Client)
    participant Server as zk-DevPay Cloud Server
    participant Verifier as zk-devpay-verifier
    participant SecretMgr as Cloud Secret Manager
    participant DB as Firestore Database
    participant GitHub as GitHub Repository
    participant Slack as Slack (Employer)
    actor Employer as Employer

    Developer->>Server: POST /api/session/register
    Server->>Server: Generate RSA-2048 key pair
    Server->>SecretMgr: Store private key
    Server->>DB: Save session and public key metadata
    Server-->>Developer: Session ID and RSA public key

    Developer->>Server: POST /api/session/log (encrypted prompt)
    Server->>DB: Store encrypted log

    Developer->>Server: POST /api/session/settle
    Server->>SecretMgr: Retrieve session private key
    Server->>Server: Decrypt prompts in memory only
    Server->>GitHub: Fetch issue-linked diff
    Server->>Verifier: POST /api/verify
    Verifier-->>Server: Verification score and audit result
    Server->>DB: Purge encrypted logs

    alt Verification passed
        Server->>Server: Solana Devnet USDC transfer
        Server-->>Developer: settled + transaction signature
    else Verification failed
        Server->>DB: pending_manual_review
        Server->>Slack: Alert employer
        Employer->>Server: POST /api/session/review
        Server-->>Developer: Approved or rejected
    end
```

---

## Core Features

* **Automated Key Vending:** RSA-2048 key pairs per session. Public keys are returned to the client; private keys live in Secret Manager.
* **Privacy-Preserving Decryption and Purging:** Prompts are decrypted only in memory during settlement, then logs are permanently deleted.
* **Dual-Validation Engine:** GitHub diff context plus external Gemini verification via `zk-devpay-verifier`.
* **Hybrid Settlement:** Auto-pays on high alignment scores (threshold: `VERIFICATION_PASS_THRESHOLD`, default 80, and `auditResult=clean`); otherwise escalates to manual review.
* **Employer Slack Alerts:** Failed verification triggers a Slack message (best effort — a Slack outage never blocks the pipeline). See [slack/README.md](slack/README.md).
* **Structured Observability:** Every pipeline stage emits a JSON log (`event`, `sessionId`, `severity`) parseable by Cloud Logging — e.g. `settle.started`, `settle.verified`, `payout.confirmed`, `tee.job_timed_out`. Wallet addresses are masked; prompt plaintext is never logged.
* **Stale Job Sweeper (V2):** TEE jobs with no callback within `TEE_JOB_TIMEOUT_MINUTES` (default 15) are failed and their sessions reverted to `active` automatically.

---

## Tech Stack

* **Cloud Run** — Node.js/TypeScript Express API
* **Cloud Secret Manager** — RSA private keys, employer wallet, tokens
* **Firestore** — Sessions and encrypted logs
* **zk-devpay-verifier** — Gemini alignment scoring (separate Cloud Run service)
* **Solana Devnet** — USDC micro-payments
* **Slack** — Employer anomaly notifications

---

## Core API Endpoints

### 1. Session and Key Management

```http
POST /api/session/register
```

```json
{
  "developerWallet": "YourSolanaDevnetWalletAddress",
  "projectId": "owner/repo",
  "issueId": 104
}
```

```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "rsaPublicKey": "-----BEGIN PUBLIC KEY-----\n...",
  "status": "active"
}
```

### 2. Log Ingestion

```http
POST /api/session/log
```

```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "encryptedPrompt": "base64_encoded_encrypted_string_here",
  "tokenCount": {
    "promptTokens": 142,
    "completionTokens": 310,
    "totalTokens": 452
  },
  "timestamp": "2026-07-20T03:03:25Z"
}
```

```json
{
  "status": "logged",
  "accumulatedTokens": 15430
}
```

The `encryptedPrompt` format is hybrid encryption produced with the vended
public key: `RSA-OAEP(SHA-256)`-wrapped AES-256-GCM key + IV + auth tag +
ciphertext, base64-encoded. The server never decrypts it at log time.

### 3. Settlement and Verification

```http
POST /api/session/settle
```

**Auto-payment approval:**

```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "status": "settled",
  "verificationScore": 96,
  "auditResult": "clean",
  "transactionHash": "SolanaDevnetTxSignatureBase58"
}
```

**Escalation / anomaly flagged (Slack alert sent):**

```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "status": "pending_manual_review",
  "verificationScore": 42,
  "auditResult": "anomaly_detected",
  "reason": "Token consumption is highly disproportionate to the actual GitHub code diff changes generated."
}
```

**V2 (`VERIFIER_MODE=tee`) only — asynchronous response:**

```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "status": "processing",
  "verifierMode": "tee",
  "jobId": "job_1a2b3c4d5e6f7a8b",
  "message": "Verification is running inside a Confidential Space TEE. Poll GET /api/session/:sessionId for the result."
}
```

### 4. Session Status (Polling)

```http
GET /api/session/:sessionId
```

Returns `status`, `accumulatedTokens`, and (once resolved) `verificationScore`,
`auditResult`, `transactionHash`, `reason`. Required in V2 where settle
returns immediately; useful for dashboards in V1.

### 5. Manual Review (Employer)

```http
POST /api/session/review
x-employer-api-key: <EMPLOYER_API_KEY>
```

```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "action": "approve"
}
```

### 6. Health Check

```http
GET /health
```

### Internal endpoints (V2 / TEE only)

`GET /api/internal/jobs/:jobId`, `POST /api/internal/jobs/:jobId/result`,
`POST /api/internal/jobs/:jobId/fail` — consumed exclusively by the TEE
workload, authenticated with a one-time `x-job-token` header (only its
SHA-256 hash is stored). Not used in V1.

---

## Local development (full stack)

Clone the three repos as siblings (names matter for the relative notes below):

```text
devpay/
  zk-devpay-server/     # this repo — core :8080 + web BFF :8081 + SPA :5173
  zk-devpay-verifier/   # AI verifier :8090
  zk-devpay-client/     # desktop bridge (optional)
```

**Prerequisites:** Node.js 20+, Python 3.9+ (client only), gcloud CLI, Java 21+ (Firestore emulator).

### Port map

| Service | Port | Repo |
|---------|------|------|
| Firestore emulator | `8686` | (gcloud) |
| Core API | `8080` | zk-devpay-server |
| Web BFF | `8081` | zk-devpay-server / `web/backend` |
| Web SPA (Vite) | `5173` | zk-devpay-server / `web/frontend` |
| Verifier (V1 HTTP) | `8090` | zk-devpay-verifier |
| Client gateway (Basic) | `4001` (or `GATEWAY_PORT`) | zk-devpay-client |

### 1) Firestore emulator

```bash
gcloud emulators firestore start --host-port=127.0.0.1:8686
```

### 2) Core API (`zk-devpay-server`)

```bash
cd zk-devpay-server
cp .env.example .env
```

Minimum `.env` for local PoC:

```env
PORT=8080
GCP_PROJECT_ID=zk-devpay-local
FIRESTORE_EMULATOR_HOST=127.0.0.1:8686
LOCAL_SECRETS_DIR=./.local-secrets
VERIFIER_MODE=http
VERIFIER_SERVICE_URL=http://localhost:8090
EMPLOYER_API_KEY=local-dev-key
# Optional for real settle: GITHUB_TOKEN, Solana wallet secret, Slack
```

> **Naming note:** `EMPLOYER_API_KEY` is a **service shared secret** for core
> `POST /api/session/review` (header `x-employer-api-key`). It is **not**
> employer personal data. Humans log into the web BFF with email/password JWT;
> only the BFF (or ops) should hold this env var.

```bash
npm install
npm run dev
# health: http://localhost:8080/health
```

If `tsx`/`node_modules` acts up: `npm run build && node dist/index.js`.

### 3) Verifier (`zk-devpay-verifier`)

```bash
cd zk-devpay-verifier
cp .env.example .env
# set GEMINI_API_KEY=...
npm install
npm run dev
# health: http://localhost:8090/health
```

Skip this terminal if you only need auth/jobs/escrow UI (no settle AI score).

### 4) Web BFF + SPA (`zk-devpay-server/web`)

```bash
cd zk-devpay-server/web/backend
cp .env.example .env
# CORE_API_URL=http://localhost:8080
# EMPLOYER_API_KEY=local-dev-key   # match core
# PAYMENTS_MOCK=true
# FIRESTORE_EMULATOR_HOST=127.0.0.1:8686
npm install
npm run dev
# health: http://localhost:8081/health
```

```bash
cd zk-devpay-server/web/frontend
npm install
npm run dev
# UI: http://localhost:5173  (/api proxied to :8081)
```

### 5) Desktop client (optional — job status / Basic metering)

```bash
cd zk-devpay-client
# .env — service URLs only, no provider API keys:
# WEB_BFF_URL=http://localhost:8081
# CORE_API_URL=http://localhost:8080
# GATEWAY_PORT=4001
python -m venv venv
# Windows: venv\Scripts\activate
pip install litellm cryptography requests PyQt6 uvicorn fastapi
python app_ui.py
```

Web **My Page** → device code → Link → metering **Off** (status only) or **Basic** (token tests via OpenAI-compatible calls to `http://127.0.0.1:4001/v1`).

### Quick demo (marketplace, no AI settle)

With emulator + core + BFF + SPA up:

1. Employer: sign up → Post job (work budget) → Escrow → **Confirm without chain**.
2. Developer: sign up + wallet → Accept → Start work → Submit (git URL / files).
3. Device-link the client for live status / optional Basic token heartbeats.

```bash
# from zk-devpay-server root
node scripts/web-e2e.mjs
```

Core-only smoke (register → log → settle; needs verifier + GitHub for full settle):

```bash
npm run build
node scripts/local-e2e.mjs
```

Unit tests:

```bash
npm test
```

See [web/README.md](web/README.md), [docs/LOCAL_METERING_DESIGN.md](docs/LOCAL_METERING_DESIGN.md), and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## Security and Privacy Guarantees

* **Zero-Knowledge Employer Oversight:** Employers see scores and diffs, never raw prompts.
* **Memory-Only Decryption:** Plaintext exists only during the settle pipeline — in server memory (V1) or exclusively inside the Confidential Space enclave (V2).
* **Instant Post-Settlement Purge:** Encrypted logs are deleted the moment verification resolves, pass or fail. V2 job snapshots are purged on completion as well.
* **No Sensitive Data in Logs:** Structured logs carry counts, lengths, and scores only; wallets are masked (`BQWW...yKk1`), and free-form error text is truncated before persisting.
* **Double-Payment Guard:** If the status write fails after an on-chain transfer, the session is not reverted (retry-safe) and a `CRITICAL` log carries the transaction signature for reconciliation.
* **V2 Hardening Path:** Attestation-gated key release (Workload Identity Pool pinned to the verifier image digest) is documented in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — with it, even the server operator cannot decrypt prompts.
