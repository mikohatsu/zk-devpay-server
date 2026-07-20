# GCP Deployment (PoC)

## Prerequisites

- GCP project with billing enabled
- `gcloud` CLI authenticated
- Firestore Native mode enabled
- Artifact Registry repo `zk-devpay`

## Secret Manager secrets

| Secret ID | Description |
|-----------|-------------|
| `gemini-api-key` | Gemini API key (verifier only) |
| `github-token` | GitHub PAT with repo read |
| `employer-wallet-keypair` | Solana employer keypair JSON byte array |
| `employer-api-key` | Employer review endpoint key |
| `slack-bot-token` | Slack Bot OAuth token (`xoxb-...`) |
| `slack-channel-id` | Target Slack channel ID |

## Deploy order

1. **Verifier** (deploy first):

```bash
cd ../zk-devpay-verifier
gcloud builds submit --config cloudbuild.yaml
```

Note the Cloud Run URL (e.g. `https://zk-devpay-verifier-xxxxx.run.app`).

2. **Server** (set verifier URL substitution):

```bash
cd ../zk-devpay-server
gcloud builds submit --config cloudbuild.yaml \
  --substitutions=_VERIFIER_SERVICE_URL=https://YOUR-VERIFIER-URL
```

## Local development

```bash
# Terminal 1 - verifier
cd ../zk-devpay-verifier && npm install && npm run dev

# Terminal 2 - server
cp .env.example .env
# Set VERIFIER_SERVICE_URL=http://localhost:8090
npm install && npm run dev
```

## E2E demo scenarios

1. **Happy path**: register → log → settle (with GitHub diff + high score) → Solana tx signature
2. **Anomaly path**: register → log → settle (no diff) → `pending_manual_review` + Slack alert
3. **Privacy path**: after settle, Firestore `logs` subcollection is empty

## Service account permissions (Cloud Run)

- Firestore User
- Secret Manager Secret Accessor
- (V2 / TEE mode only) Compute Instance Admin — to create/delete Confidential VMs

---

## Switching to V2: Confidential Space (TEE) verifier

The codebase ships with both verifier backends. Switching is a pure config
change on the server — no code edits, no separate verifier build (the same
container image runs `RUN_MODE=server` on Cloud Run or `RUN_MODE=job` inside
the TEE).

### V1 vs V2

| | V1 (`VERIFIER_MODE=http`) | V2 (`VERIFIER_MODE=tee`) |
|---|---|---|
| Verifier runtime | Cloud Run service | One-shot Confidential Space VM per settle |
| Prompt decryption | Server memory | Inside the TEE enclave only |
| Settle response | Synchronous final result | `202`-style `processing`; poll `GET /api/session/:sessionId` |
| VM lifetime | Always-on (scale to zero) | Boots (~1-2 min), verifies, deleted by server |

### V2 setup steps

1. Create a dedicated TEE service account:

```bash
gcloud iam service-accounts create tee-verifier
# Secret access (session private keys + gemini-api-key)
gcloud projects add-iam-policy-binding $PROJECT \
  --member=serviceAccount:tee-verifier@$PROJECT.iam.gserviceaccount.com \
  --role=roles/secretmanager.secretAccessor
# Confidential Space workload user
gcloud projects add-iam-policy-binding $PROJECT \
  --member=serviceAccount:tee-verifier@$PROJECT.iam.gserviceaccount.com \
  --role=roles/confidentialcomputing.workloadUser
```

2. Push the verifier image and record its digest (pin by digest, not tag):

```bash
cd ../zk-devpay-verifier
gcloud builds submit --config cloudbuild.yaml
```

3. Flip the server env vars (Cloud Run revision update is enough):

```env
VERIFIER_MODE=tee
SERVER_PUBLIC_URL=https://zk-devpay-server-xxxxx.run.app
TEE_WORKLOAD_IMAGE=...-docker.pkg.dev/PROJECT/zk-devpay/zk-devpay-verifier@sha256:...
TEE_VM_SERVICE_ACCOUNT=tee-verifier@PROJECT.iam.gserviceaccount.com
TEE_ZONE=asia-northeast3-a
```

4. Grant the server's Cloud Run service account `roles/compute.instanceAdmin.v1`
   so it can create/delete the one-shot VMs.

### Production hardening (post-PoC)

- **Attestation-gated keys**: move session private keys behind a Workload
  Identity Pool whose attestation policy pins the verifier image digest,
  requires the non-debug Confidential Space image, and AMD SEV. Then even a
  compromised server operator cannot decrypt prompts — only the audited TEE
  image can.
- **Callback authentication**: verify the Confidential Space attestation
  token (OIDC) on `/api/internal` in addition to the one-time job token.
- **Networking**: drop the external IP on TEE VMs and use Cloud NAT.
- **Orphan sweeper**: a scheduled job that deletes `zk-verifier-*` VMs older
  than N minutes and reverts their sessions to `active`.
- Use `TEE_CONFIDENTIAL_SPACE_IMAGE=projects/confidential-space-images/global/images/family/confidential-space-debug`
  during bring-up (SSH + serial logs), and the production family for real runs.

---

## Web platform (BFF + React SPA)

The marketplace UI lives under `web/` (see [WEB_PLATFORM_DESIGN.md](WEB_PLATFORM_DESIGN.md)
and [web/README.md](../web/README.md)).

### Local

```bash
# Terminal 1 — Firestore emulator (Java 21+)
powershell -ExecutionPolicy Bypass -File scripts/start-emulator.ps1

# Terminal 2 — core API :8080
npm run dev

# Terminal 3 — web BFF :8081
cd web/backend && cp .env.example .env && npm install && npm run dev

# Terminal 4 — React SPA :5173
cd web/frontend && npm install && npm run dev
```

Smoke: `node scripts/web-e2e.mjs`

### Cloud Run (production sketch)

1. **Build frontend** into a static dist the BFF can serve:

```bash
cd web/frontend && npm ci && npm run build
```

2. **Deploy BFF** (Cloud Run) with:
   - `CORE_API_URL` = core Cloud Run URL
   - `INTERNAL_API_KEY` matching the core service
   - `JWT_SECRET`, `EMPLOYER_API_KEY`
   - `REDIS_URL` = Memorystore Redis private IP (`redis://10.x.x.x:6379`)
   - `PAYMENTS_MOCK=false`, `ESCROW_WALLET_ADDRESS=...`
   - `FRONTEND_DIST=./frontend-dist` (copy `web/frontend/dist` into the image)
   - VPC connector to reach Memorystore

3. **Memorystore Redis** (Basic tier is enough for PoC usage heartbeats):

```bash
gcloud redis instances create zk-devpay-usage \
  --size=1 --region=asia-northeast3 --redis-version=redis_7_0
```

4. Core Cloud Run: set `INTERNAL_API_KEY` so only the BFF can call
   `register` / `settle`. Keep `/api/session/log` open for the desktop client
   (E2EE ciphertext only).
