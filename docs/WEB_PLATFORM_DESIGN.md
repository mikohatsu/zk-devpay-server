# zk-DevPay Web Platform — Design Document

Web frontend/backend that turns the existing verification/settlement API
(Module 2) into a full freelance marketplace: employers post jobs, developers
accept them, work with the local `zk-devpay-client`, submit deliverables, and
get paid automatically after AI verification.

Status: **IMPLEMENTED** (M1–M5 scaffold; PoC-level).

**Billing & metering:** dual escrow (work + optional token budget) and
developer-chosen metering modes (**off** / **basic** / **deep**) are specified in
[LOCAL_METERING_DESIGN.md](./LOCAL_METERING_DESIGN.md). Employers never see
prompts; ciphertext is purged after AI verification.

---

## 1. Monorepo layout

The web platform lives inside this repository as independent packages
(each with its own `package.json`; no npm-workspace coupling so the existing
server build stays untouched):

```
zk-devpay-server/
├── src/                  # Existing core API (Module 2) — UNCHANGED
├── web/
│   ├── backend/          # Web BFF: auth, users, jobs, payments, client sync
│   │   └── src/
│   └── frontend/         # React SPA (Vite + TypeScript + Tailwind)
│       └── src/
└── docs/WEB_PLATFORM_DESIGN.md   # this file
```

Role separation:

| Layer | Responsibility |
|---|---|
| `src/` (core API) | Session keys, E2EE log storage, GitHub diff, V1/V2 verification, Solana payout, Slack alerts — already built |
| `web/backend` (BFF) | Login/JWT, roles, job board, escrow, local-client sync, orchestrates core API via internal HTTP |
| `web/frontend` | React UI for developers and employers |

The BFF calls the core API over HTTP (`CORE_API_URL`, default
`http://localhost:8080`) authenticated with a shared internal API key header
(`x-internal-api-key`) added to the core server. The core API is never exposed
directly to browsers.

---

## 2. System architecture

```mermaid
flowchart LR
    subgraph browser [Browser]
        FE[React SPA]
    end
    subgraph webbe [web/backend BFF :8081]
        AUTH[Auth JWT]
        JOBS[Jobs and Escrow]
        SYNC[Client Sync]
    end
    subgraph core [Core API :8080 existing]
        SESS[Session and Keys]
        SETTLE[Settle V1/V2]
    end
    CLIENT[zk-devpay-client PyQt]
    REDIS[(Redis token usage)]
    FS[(Firestore)]
    SOL[Solana Devnet]
    SLACK[Slack]

    FE --> AUTH
    FE --> JOBS
    JOBS --> SESS
    JOBS --> SETTLE
    CLIENT --> SYNC
    SYNC --> REDIS
    SYNC --> SESS
    AUTH --> FS
    JOBS --> FS
    SETTLE --> SOL
    SETTLE --> SLACK
    FE --> SOL
```

---

## 3. Tech stack

| Area | Choice | Notes |
|---|---|---|
| Frontend | React 18 + Vite + TypeScript | SPA |
| Styling | Tailwind CSS with Catppuccin Mocha tokens | Matches zk-devpay-client palette: bg `#1e1e2e`, card `#252434`, text `#cdd6f4`, accent `#ca9ee6`, success `#a6e3a1`, info `#89b4fa`, input `#2f2e41` |
| Data fetching | TanStack Query | polling for job status / live token usage |
| Wallet | `@solana/wallet-adapter` + Solana Pay (`@solana/pay`) | employer escrow deposit, developer wallet connect |
| Backend | Node 20 + Express + TypeScript | same conventions as core API (zod, structured logger reused) |
| Auth | JWT access (15 min) + rotating refresh (7 days) | refresh in httpOnly cookie |
| DB | Firestore (same instance as core) | new collections, `web_` prefix to avoid collisions |
| Volatile usage sync | **Redis** (ioredis) with in-memory fallback | see section 7 |
| File uploads | GCS bucket (local: `./web-uploads/`) | submission attachments |

---

## 4. Authentication and roles

- Signup with email + password (argon2 hash) and a role chosen at signup:
  `developer` or `employer`. Both roles may register a Solana wallet address
  (optional at signup, set later on My Page): developers for **payouts**,
  employers for **escrow funding** (they pay from that wallet via Solana Pay
  into the platform escrow; the custodial key then pays the developer on pass).
  Employers may also set a Slack channel (optional, falls back to server default).
- **Access token**: JWT, 15 minutes, `Authorization: Bearer`, payload
  `{ sub, role }`.
- **Refresh token**: 7 days, rotating (each refresh invalidates the previous
  one), delivered as httpOnly + Secure + SameSite=Strict cookie. Only the
  SHA-256 hash is stored server-side, mirroring the core API's job-token
  pattern.
- Role guard middleware: `requireRole('employer')` etc. Every job mutation is
  ownership-checked (employer owns job / developer is the assignee).
- **Device token for the local client**: the developer generates a short-lived
  6-digit device code on My Page; `zk-devpay-client` exchanges it once for a
  long-lived device token (hash stored). The PyQt client never handles the
  web password.

---

## 5. Firestore data model

```
web_users/{userId}
  role: 'developer' | 'employer'
  email, passwordHash, displayName
  walletAddress?          # developer payout wallet
  slackChannelId?         # employer alerts
  meteringMode?           # developer: 'off' | 'basic' | 'deep' (default off)
  deepMeteringConsentAt?  # ISO/Timestamp when Deep CA consent given
  createdAt, updatedAt

web_users/{userId}/auth_sessions/{sessionId}
  refreshTokenHash, deviceTokenHash?, expiresAt, revoked

web_jobs/{jobId}
  employerId, title, description
  githubRepo ('owner/repo'), issueId
  workBudgetUsdc          # deliverable pay (works without client metering)
  tokenRateUsdcPer1k      # 0 = no token charge
  tokenBudgetUsdc         # max token-side escrow
  budgetUsdc              # escrow total = work + token budgets
  requireMetering?        # default false
  status: 'draft' | 'open' | 'assigned' | 'working' | 'submitted'
        | 'verifying' | 'pending_review' | 'completed' | 'rejected' | 'cancelled'
  assignedDeveloperId?
  coreSessionId?          # link to core sessions/{sessionId}
  escrowPaymentId?
  lastUsageSync?: { totalTokens, syncedAt }   # periodic flush from Redis
  createdAt, updatedAt

web_submissions/{submissionId}
  jobId, developerId
  gitUrl?, attachments: [{ gcsPath, fileName, size }]
  note, submittedAt

web_payments/{paymentId}
  jobId, employerId, developerId?
  type: 'escrow_deposit' | 'payout' | 'refund'
  amountUsdc
  solanaPayReference?     # escrow: Solana Pay reference pubkey
  solanaSignature?        # confirmed tx
  status: 'pending' | 'confirmed' | 'failed'
  createdAt, updatedAt
```

Job status lifecycle:

```mermaid
stateDiagram-v2
    [*] --> draft: employer creates
    draft --> open: escrow confirmed
    open --> assigned: developer accepts
    assigned --> working: client heartbeat starts
    working --> submitted: developer submits work
    submitted --> verifying: settle called
    verifying --> completed: pass and auto payout
    verifying --> pending_review: fail and Slack alert
    pending_review --> completed: employer approves
    pending_review --> rejected: employer rejects
    open --> cancelled: employer cancels
```

The core API keeps its own `sessions` collection; `web_jobs.coreSessionId` is
the join key. Session status is the verification source of truth; job status
is the marketplace source of truth.

---

## 6. End-to-end flow

1. **Job creation (employer)** — employer fills title/description/GitHub
   repo + issue/budget. Job starts as `draft`.
2. **Escrow (Solana Pay)** — backend creates a Solana Pay transfer request
   (recipient = platform escrow wallet, the same custodial wallet the core
   API already uses for payouts; `reference` = fresh keypair pubkey).
   Frontend renders the QR / wallet-adapter button. Backend polls
   `findReferenceOnChain` until confirmed, then `draft -> open`.
3. **Accept (developer)** — developer browses the open-job board and accepts:
   `open -> assigned`.
4. **Start work + local sync** — developer clicks "Start work":
   - BFF calls core `POST /api/session/register` (developer wallet, repo,
     issue) and stores `coreSessionId`.
   - Frontend shows a deep link `zkdevpay://start?code=<one-time-code>` and a
     manual fallback code. The client exchanges it via the sync API for the
     job context: `coreSessionId`, `rsaPublicKeyPem`, core log endpoint.
   - Client heartbeats flip the job to `working`.
5. **During work** — the client encrypts prompts with the vended public key
   and posts them to core `POST /api/session/log` (direct; already E2EE), and
   sends a lightweight usage heartbeat to the BFF every 30 s (Redis only).
   The web UI polls `GET /jobs/:id/usage` to show live token consumption.
6. **Submission** — developer submits git URL + optional file attachments.
   `working -> submitted`.
7. **Verification** — BFF calls core `POST /api/session/settle`.
   - `VERIFIER_MODE=http` (V1): synchronous result.
   - `VERIFIER_MODE=tee` (V2): `processing` response; BFF polls core
     `GET /api/session/:sessionId` until resolved. Job shows `verifying`.
8. **Outcome** — handled by the core API already:
   - Pass: automatic USDC payout from the escrow wallet + tx signature;
     job -> `completed`, payout recorded in `web_payments`.
   - Fail: Slack alert to employer; job -> `pending_review`. Employer
     approves (payout) or rejects on the review page (core
     `POST /api/session/review`).

### Client changes required (zk-devpay-client, PyQt)

- Register the `zkdevpay://` custom protocol (Windows registry / macOS plist)
  or poll `GET /client/assignment` with the device token as fallback.
- Replace legacy `/v1/public-key` + `/v1/secure-verify` calls with the
  current core API: use the vended per-session key and
  `POST /api/session/log` payload format.
- Add device-token storage and the 30 s usage heartbeat.

---

## 7. Token usage sync — why Redis

Heartbeats are frequent (every 30 s per active job), overwrite-only, and
worthless after the job ends — a bad fit for Firestore (write cost, doc churn)
and for server memory alone (lost on restart, breaks with >1 instance).

- **Write path**: `HSET usage:{jobId} totalTokens <n> lastSyncAt <ts>` with a
  TTL of 24 h. O(1), volatile by design.
- **Read path**: web UI polls the BFF, which reads the Redis hash.
- **Durability**: a 5-minute flusher copies the latest value to
  `web_jobs.lastUsageSync` — coarse history is enough because the
  authoritative token count lives in the core API's encrypted logs
  (`accumulatedTokens`) and is finalized at settle time.
- **Liveness**: no heartbeat for 10 min -> job flagged "sync lost" in UI
  (informational only; does not change status).
- **Local dev**: `REDIS_URL` unset -> in-memory Map fallback so contributors
  do not need Redis installed. Production: GCP Memorystore.

---

## 8. Web backend API surface (`web/backend`, port 8081)

```
# Auth
POST   /api/auth/signup            { email, password, role, displayName, walletAddress? }
POST   /api/auth/login             -> access token + refresh cookie
POST   /api/auth/refresh           -> rotate refresh, new access token
POST   /api/auth/logout            -> revoke session

# Me
GET    /api/me
PATCH  /api/me                     { displayName?, walletAddress?, slackChannelId? }
POST   /api/me/device-code         -> 6-digit code (5 min TTL) for the local client

# Jobs
POST   /api/jobs                   employer; creates draft
GET    /api/jobs?status=open       board (developer) / own jobs (employer)
GET    /api/jobs/:id
POST   /api/jobs/:id/escrow        employer; -> Solana Pay request (recipient, amount, reference)
POST   /api/jobs/:id/accept        developer
POST   /api/jobs/:id/start         developer; registers core session, -> deep link + one-time code
GET    /api/jobs/:id/usage         live token usage (Redis)
POST   /api/jobs/:id/submit        developer; { gitUrl?, note } + multipart attachments
POST   /api/jobs/:id/review        employer; { action: approve | reject } -> proxies core review

# Local client sync (device-token auth: x-device-token)
POST   /api/client/link            { deviceCode } -> device token
GET    /api/client/assignment      current job + coreSessionId + rsaPublicKeyPem + billing + meteringMode
POST   /api/client/usage           { jobId, totalTokens } heartbeat -> Redis (basic/deep only)
PATCH  /api/client/metering        { meteringMode, deepMeteringConsent? }
POST   /api/client/unlink

# Payments
GET    /api/payments               my payment history
```

Core API addition (small): an `x-internal-api-key` guard so only the BFF
can call `register`/`settle`/`review` in deployed environments.

---

## 9. Frontend pages

| Route | Page | Role |
|---|---|---|
| `/login`, `/signup` | Auth (role select at signup) | public |
| `/jobs` | Job board: open jobs, filters; employers see their own postings | both |
| `/jobs/new` | Create job + escrow deposit (Solana Pay QR / wallet button) | employer |
| `/jobs/:id` | Detail: status timeline, live token usage, submit form, verification score, payout tx link | both |
| `/review` | Pending-review queue: approve / reject | employer |
| `/me` | Profile, wallet connect, device code issuance, payment history | both |

Design language: Catppuccin Mocha dark theme (same palette as the desktop
client), rounded 12 px cards, single accent color `#ca9ee6`, USDC amounts in
`#a6e3a1`.

---

## 10. Security notes

- Passwords: argon2id. Refresh/device tokens: stored as SHA-256 hashes only.
- Core API not browser-reachable; BFF-to-core via internal API key (later:
  Cloud Run service-to-service IAM).
- Prompt privacy unchanged: the browser and BFF never see prompt plaintext —
  E2EE stays between the PyQt client and the core pipeline (V1 memory /
  V2 TEE).
- Escrow wallet is the existing custodial Secret Manager keypair (PoC).
  Post-PoC: per-job escrow PDA on-chain.
- File uploads: size/type limits, GCS object keys never user-controlled.

---

## 11. Implementation milestones

1. **M1 — Scaffold + Auth**: `web/backend`, `web/frontend` scaffolds, signup /
   login / refresh / logout, role guards, My Page skeleton.
2. **M2 — Jobs**: job CRUD, board, detail page, accept flow, Firestore models.
3. **M3 — Client sync**: device code/token, Redis usage heartbeat + live UI,
   core session registration on start, zk-devpay-client patch.
4. **M4 — Payments + verification**: Solana Pay escrow, submit form + uploads,
   settle orchestration (V1 sync / V2 poll), review page, payout display.
5. **M5 — Polish**: E2E demo script, docs, deployment config (Cloud Run x2 +
   Memorystore).
