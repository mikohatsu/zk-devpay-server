# zk-DevPay Verification Server (Module 2)

AI-powered privacy-preserving verification and automated settlement gateway.

This repository contains Module 2 (Verification and Settlement Cloud) of the zk-DevPay system. It serves as a secure, GCP-native backend that manages developer sessions, automates RSA key vending for end-to-end encryption (E2EE), decrypts and evaluates developer prompts using the Google Gemini API to verify contract-alignment, and orchestrates automated Web3 settlement or manual employer escalation.

---

## Architecture Blueprint

```mermaid
sequenceDiagram
    autonumber
    actor Developer as Developer (Client)
    participant Server as zk-DevPay Cloud Server
    participant SecretMgr as Cloud Secret Manager
    participant DB as Firestore Database
    participant LLM as Gemini API (Validator)
    participant GitHub as GitHub Repository
    actor Employer as Employer

    %% Phase 1: Session Initialization & Key Vending
    Developer->>Server: POST /api/session/register (Wallet & Project ID)
    Active Server->>SecretMgr: Generate & Store RSA Key Pair
    SecretMgr-->>Server: Return RSA Public Key
    Server->>DB: Save Session State & Public Key Metadata
    Server-->>Developer: Return Session ID & RSA Public Key

    %% Phase 2: Secure Real-Time Tracking
    Note over Developer: Intercepts Gemini API Calls Local (Port 4000)
    Note over Developer: Encrypts Prompt Payloads with RSA Public Key
    Developer->>Server: POST /api/session/log (Encrypted Prompt, Token Count)
    Server->>DB: Store Encrypted Log for Active Session

    %% Phase 3: AI-Driven Verification & Automated Settlement
    Developer->>Server: POST /api/session/settle (Request Payout)
    Active Server->>SecretMgr: Retrieve Private Key for Session ID
    Server->>Server: Decrypt Prompt Logs in Secure Memory
    Server->>GitHub: Fetch Commits, Issues & Diff Output
    Server->>LLM: Analyze Decrypted Prompts vs. Github Diff & Work Hours
    LLM-->>Server: Return Verification Score & Anomaly Report
    Server->>Server: Purge Decrypted Prompts from Memory & DB (Erase Logs)

    alt Verification Passed (High Alignment / No Anomaly)
        Server->>Server: Trigger Automated Web3 Settlement (USDC Transfer)
        Server-->>Developer: Return Payment Settlement Status
    else Verification Failed (Low Alignment / Anomaly Detected)
        Server->>DB: Flag Session with Pending Review
        Server->>Employer: Alert Employer of Anomaly (Staging Feedback Triggered)
        Employer->>GitHub: Visually Inspect Code Diff
        Employer->>Server: Manual Override / Force Approval or Reject
        Server-->>Developer: Return Settlement Result (Approved/Rejected)
    end
```

---

## Core Features

* **Automated Key Vending and Management:** Generates unique RSA-2048 key pairs dynamically per development session or project contract. Public keys are vended to the desktop client dashboard on session start, while private keys are secured inside Google Cloud Secret Manager.
* **Privacy-Preserving Decryption and Purging:** Decryption of sensitive developer prompt logs occurs strictly within volatile server memory during the validation process. Following verification and Web3 payout, all logs are permanently purged from database tables and storage.
* **Dual-Validation Engine (Gemini AI & Git Diff Alignment):** Combines LLM prompt analysis with GitHub commit history, code diffs, and developer work duration to verify that accumulated tokens were genuinely consumed on the employer's tasks.
* **Hybrid Settlement Workflow:** Automates micro-payments for standard contributions that show clean alignment. If anomalies are flagged (e.g., mismatch between token count, task description, and actual code output), the system suspends auto-payment and escalates to the employer with detailed visual metrics.
* **Custom Environment and Staging Support:** Engineered to support flexible staging, visual metrics dashboards, and sandbox testing networks for employers and developers.

---

## Tech Stack and GCP Infrastructure

The verification server is built as a cloud-native platform utilizing the Google Cloud Platform infrastructure:

* **Cloud Run:** Serverless container execution hosting the core Node.js/TypeScript Express APIs, managing incoming logs and running prompt analysis pipelines.
* **Cloud Secret Manager:** Secure, hardware-backed storage for RSA private keys, private wallets, and GitHub access tokens.
* **Firebase Firestore:** Low-latency NoSQL database hosting session statuses, token aggregations, public keys, and contract metadata.
* **Google Gemini API:** Utilized server-side to conduct objective code alignment audits, cross-referencing decrypted developer inputs against target GitHub repository states.

---

## Core API Endpoints

### 1. Session and Key Management

```http
POST /api/session/register
```
* **Description:** Initiates a new development session, provisions a dynamic RSA key pair, and returns the public key.
* **Request Payload:**
```json
{
  "developerWallet": "YourSolanaDevnetWalletAddress",
  "projectId": "target-github-repo-id",
  "issueId": 104
}
```
* **Response Payload:**
```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "rsaPublicKey": "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0...",
  "status": "active"
}
```

### 2. Log Ingestion

```http
POST /api/session/log
```
* **Description:** Receives encrypted prompt packets and tracks accumulated token metrics in real time.
* **Request Payload:**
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
* **Response Payload:**
```json
{
  "status": "logged",
  "accumulatedTokens": 15430
}
```

### 3. Settlement and Verification

```http
POST /api/session/settle
```
* **Description:** Initiates secure decryption, fetches current GitHub branch metrics, queries Gemini for task-matching validation, purges raw prompt states, and triggers payouts.
* **Request Payload:**
```json
{
  "sessionId": "sess_8f29d10eab83120c"
}
```
* **Response Payload (Auto-Payment Approval):**
```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "status": "settled",
  "verificationScore": 96,
  "auditResult": "clean",
  "transactionHash": "0xBlockchainTxHashResult"
}
```
* **Response Payload (Escalation / Anomaly Flagged):**
```json
{
  "sessionId": "sess_8f29d10eab83120c",
  "status": "pending_manual_review",
  "verificationScore": 42,
  "auditResult": "anomaly_detected",
  "reason": "Token consumption is highly disproportionate to the actual GitHub code diff changes generated."
}
```

---

## Security and Privacy Guarantees

* **Zero-Knowledge Employer Oversight:** The employer can never access the developer's raw prompt inputs, preventing the leakage of private workflows, custom developer prompts, or credentials.
* **Memory-Only Decryption:** Private keys from Secret Manager only reside in Cloud Run temporary container memory during the `/api/session/settle` pipeline, ensuring no decrypted states are stored on durable disks.
* **Instant Post-Settlement Purge:** All logged prompt fields are set to null or completely deleted as soon as the verification phase resolves, keeping database overhead light and maximizing developer privacy.
