import { Timestamp } from '@google-cloud/firestore';

export type UserRole = 'developer' | 'employer';

/**
 * Developer preference for local AI metering (stored on web_users, not a secret).
 * off   — status sync only; work-budget payout
 * basic — OpenAI-compatible localhost gateway
 * deep  — optional MITM (experimental; breaks Cursor Agent)
 */
export type MeteringMode = 'off' | 'basic' | 'deep';

export interface WebUserDocument {
  userId: string;
  role: UserRole;
  email: string;
  passwordHash: string;
  displayName: string;
  /** Developer: payout destination. Employer: funding wallet used for escrow deposits. */
  walletAddress?: string;
  /** Employer alert channel override (falls back to the core default). */
  slackChannelId?: string;
  /** Developer local AI metering preference. Default: off. */
  meteringMode?: MeteringMode;
  /** When the developer accepted Deep (local CA) metering. */
  deepMeteringConsentAt?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/**
 * One row per issued refresh token or device token. Only SHA-256 hashes are
 * stored; the raw token travels once to the client.
 */
export interface AuthSessionDocument {
  authSessionId: string;
  userId: string;
  kind: 'refresh' | 'device';
  tokenHash: string;
  expiresAt: Timestamp;
  revoked: boolean;
  createdAt: Timestamp;
}

/** Short-lived 6-digit code the developer shows to the local client. */
export interface DeviceCodeDocument {
  code: string;
  userId: string;
  expiresAt: Timestamp;
  used: boolean;
  createdAt: Timestamp;
}

export type JobStatus =
  | 'draft'
  | 'open'
  | 'assigned'
  | 'working'
  | 'submitted'
  | 'verifying'
  | 'pending_review'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export interface JobDocument {
  jobId: string;
  employerId: string;
  title: string;
  description: string;
  /** Tech-stack labels for board filtering (e.g. React, Solana, Python). */
  techStack: string[];
  /** Optional employer reference URLs (docs, Figma, GitHub, etc.). */
  referenceLinks: string[];
  /** Optional employer briefing attachments. */
  employerAttachments: SubmissionAttachment[];
  /**
   * Filled by the developer at submit (or start) for AI verification.
   * Not required at job creation.
   */
  githubRepo?: string;
  issueId?: number;
  /**
   * Deliverable pay — always claimable even if the developer never meters AI.
   * Escrow locks workBudgetUsdc + tokenBudgetUsdc.
   */
  workBudgetUsdc: number;
  /** USDC charged per 1_000 tokens when metering is on. 0 = free tokens. */
  tokenRateUsdcPer1k: number;
  /** Max USDC reserved for the token component of escrow. */
  tokenBudgetUsdc: number;
  /**
   * Escrow total (= workBudgetUsdc + tokenBudgetUsdc). Kept for backward
   * compatibility with UIs that only show a single budget.
   */
  budgetUsdc: number;
  /** If true, developer must use basic/deep metering while working. */
  requireMetering?: boolean;
  status: JobStatus;
  assignedDeveloperId?: string;
  /** Join key into the core API's sessions collection. */
  coreSessionId?: string;
  /** Vended public key, relayed to the local client for prompt E2EE. */
  rsaPublicKeyPem?: string;
  escrowPaymentId?: string;
  /** Coarse usage snapshot flushed from Redis every few minutes. */
  lastUsageSync?: { totalTokens: number; syncedAt: Timestamp };
  /** Final verification outcome copied from the core session. */
  verificationScore?: number;
  auditResult?: 'clean' | 'anomaly_detected';
  transactionHash?: string;
  reviewReason?: string;
  /** Last settle attempt error (job stays 'submitted' and can retry). */
  verifyError?: string;
  /** Set when the developer clicks Start work; used for elapsed-time UI. */
  workStartedAt?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface SubmissionAttachment {
  storagePath: string;
  fileName: string;
  size: number;
}

export interface SubmissionDocument {
  submissionId: string;
  jobId: string;
  developerId: string;
  gitUrl?: string;
  githubRepo?: string;
  issueId?: number;
  note?: string;
  attachments: SubmissionAttachment[];
  submittedAt: Timestamp;
}

export type PaymentType = 'escrow_deposit' | 'payout' | 'refund';
export type PaymentStatus = 'pending' | 'confirmed' | 'failed';

export interface PaymentDocument {
  paymentId: string;
  jobId: string;
  employerId: string;
  developerId?: string;
  type: PaymentType;
  amountUsdc: number;
  /** Solana Pay reference pubkey (escrow deposits only). */
  solanaPayReference?: string;
  /** Solana Pay URL shown as QR / wallet link. */
  solanaPayUrl?: string;
  solanaSignature?: string;
  status: PaymentStatus;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** JWT payload for access tokens. */
export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
}
