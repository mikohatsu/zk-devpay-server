export type UserRole = 'developer' | 'employer';

export type MeteringMode = 'off' | 'basic' | 'deep';

export interface User {
  userId: string;
  role: UserRole;
  email: string;
  displayName: string;
  walletAddress?: string;
  slackChannelId?: string;
  meteringMode?: MeteringMode;
  deepMeteringConsentAt?: string;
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

export interface Submission {
  submissionId: string;
  gitUrl?: string;
  githubRepo?: string;
  issueId?: number;
  note?: string;
  attachments: { fileName: string; size: number }[];
  submittedAt: string;
}

export interface JobAttachment {
  fileName: string;
  size: number;
}

export interface Job {
  jobId: string;
  employerId: string;
  title: string;
  description: string;
  techStack: string[];
  referenceLinks: string[];
  employerAttachments: JobAttachment[];
  githubRepo?: string;
  issueId?: number;
  workBudgetUsdc: number;
  tokenRateUsdcPer1k: number;
  tokenBudgetUsdc: number;
  budgetUsdc: number;
  requireMetering?: boolean;
  status: JobStatus;
  assignedDeveloperId?: string;
  coreSessionId?: string;
  escrowPaymentId?: string;
  lastUsageSync?: { totalTokens: number; syncedAt: string };
  verificationScore?: number;
  auditResult?: 'clean' | 'anomaly_detected';
  transactionHash?: string;
  reviewReason?: string;
  verifyError?: string;
  workStartedAt?: string;
  createdAt: string;
  updatedAt: string;
  submissions?: Submission[];
  deepLink?: string;
}

export interface Payment {
  paymentId: string;
  jobId: string;
  type: 'escrow_deposit' | 'payout' | 'refund';
  amountUsdc: number;
  status: 'pending' | 'confirmed' | 'failed';
  solanaPayUrl?: string;
  solanaSignature?: string;
  createdAt: string;
}

export interface Usage {
  jobId: string;
  totalTokens: number;
  syncedAt: string | null;
  syncLost: boolean;
}

/** Suggested labels for the tech-stack picker (employers can still type custom). */
export const TECH_SUGGESTIONS = [
  'React',
  'TypeScript',
  'Node.js',
  'Python',
  'Solana',
  'Rust',
  'Go',
  'PostgreSQL',
  'Firestore',
  'Docker',
  'GCP',
  'Next.js',
];
