import { Timestamp } from '@google-cloud/firestore';

export type SessionStatus =
  | 'active'
  | 'processing'
  | 'settled'
  | 'pending_manual_review'
  | 'rejected';

export interface TokenCount {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface SessionDocument {
  sessionId: string;
  developerWallet: string;
  projectId: string;
  issueId: number;
  /** Public half of the per-session RSA key; client uses it for hybrid E2EE. */
  rsaPublicKeyPem: string;
  status: SessionStatus;
  /** Sum of tokenCount.totalTokens from encrypted log appends (authoritative). */
  accumulatedTokens: number;
  /**
   * Dual billing — copied from the marketplace job at register.
   * workBudgetUsdc: pay for deliverable even with zero AI logs.
   * tokenRateUsdcPer1k / tokenBudgetUsdc: optional metered AI component + escrow cap.
   */
  workBudgetUsdc?: number;
  tokenRateUsdcPer1k?: number;
  tokenBudgetUsdc?: number;
  /**
   * When true, settle may proceed with zero encrypted logs (metering off /
   * work-only jobs). When false/omit, settle requires at least one log.
   */
  allowEmptyLogs?: boolean;
  /** Set after ciphertext + private key are deleted post-verification. */
  promptsPurgedAt?: Timestamp;
  verificationScore?: number;
  auditResult?: 'clean' | 'anomaly_detected';
  transactionHash?: string;
  reviewReason?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Ciphertext blob only — employers never receive this via public APIs. */
export interface EncryptedLogDocument {
  encryptedPrompt: string;
  tokenCount: TokenCount;
  timestamp: string;
  createdAt: Timestamp;
}

export interface VerificationResult {
  verificationScore: number;
  auditResult: 'clean' | 'anomaly_detected';
  reason?: string;
}

export interface RegisterSessionRequest {
  developerWallet: string;
  projectId: string;
  issueId: number;
  workBudgetUsdc?: number;
  tokenRateUsdcPer1k?: number;
  tokenBudgetUsdc?: number;
  allowEmptyLogs?: boolean;
}

export interface LogSessionRequest {
  sessionId: string;
  encryptedPrompt: string;
  tokenCount: TokenCount;
  timestamp: string;
}

export interface SettleSessionRequest {
  sessionId: string;
}

export interface ReviewSessionRequest {
  sessionId: string;
  action: 'approve' | 'reject';
}

// ---------------------------------------------------------------------------
// Verification job types (used by V2 / TEE mode only).
//
// In V2 (VERIFIER_MODE=tee) the server never decrypts prompts. Instead it
// snapshots the encrypted payload + GitHub context into a Firestore job
// document, boots a one-shot Confidential Space VM, and the TEE workload
// pulls this job, decrypts inside the TEE, and posts the result back.
// ---------------------------------------------------------------------------

export type VerificationJobStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface VerificationJobDocument {
  jobId: string;
  sessionId: string;
  /** SHA-256 hash of the one-time job token; plain token travels only to the TEE. */
  jobTokenHash: string;
  status: VerificationJobStatus;
  /** Encrypted prompts snapshot. Purged when the job completes. */
  encryptedPrompts: string[];
  diffSnippet: string;
  issueTitle: string;
  accumulatedTokens: number;
  commitCount: number;
  /** Compute Engine instance name so the server can delete the VM on completion. */
  teeVmName?: string;
  result?: VerificationResult;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Payload the TEE workload fetches from GET /api/internal/jobs/:jobId. */
export interface VerificationJobPayload {
  jobId: string;
  sessionId: string;
  encryptedPrompts: string[];
  diffSnippet: string;
  issueTitle: string;
  accumulatedTokens: number;
  commitCount: number;
}

/** Unified settle response for both verifier modes. */
export type SettleResponse =
  | {
      sessionId: string;
      status: 'settled';
      verificationScore: number;
      auditResult: 'clean' | 'anomaly_detected';
      transactionHash: string;
    }
  | {
      sessionId: string;
      status: 'pending_manual_review';
      verificationScore: number;
      auditResult: 'clean' | 'anomaly_detected';
      reason: string;
    }
  | {
      // V2 (TEE) only: verification continues asynchronously inside the
      // Confidential Space VM. Poll GET /api/session/:sessionId for the outcome.
      sessionId: string;
      status: 'processing';
      verifierMode: 'tee';
      jobId: string;
      message: string;
    };
