// Verification job store — used by V2 (VERIFIER_MODE=tee) only.
//
// A job document is the handoff point between the server and the one-shot
// Confidential Space VM: the server writes the encrypted payload + GitHub
// context here, the TEE workload pulls it (authenticated by a one-time job
// token), and the result flows back through /api/internal routes.
import { createHash, randomBytes } from 'crypto';
import { FieldValue, Firestore, Timestamp } from '@google-cloud/firestore';
import { config } from '../config';
import {
  VerificationJobDocument,
  VerificationJobPayload,
  VerificationResult,
} from '../types/session.types';

const firestore = new Firestore({
  projectId: config.gcpProjectId || undefined,
  databaseId: config.firestoreDatabaseId,
});

const jobs = firestore.collection('verificationJobs');

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface CreatedJob {
  jobId: string;
  /** Plain one-time token. Passed to the TEE VM only; Firestore stores the hash. */
  jobToken: string;
}

export async function createVerificationJob(input: {
  sessionId: string;
  encryptedPrompts: string[];
  diffSnippet: string;
  issueTitle: string;
  accumulatedTokens: number;
  commitCount: number;
}): Promise<CreatedJob> {
  const jobId = `job_${randomBytes(8).toString('hex')}`;
  const jobToken = randomBytes(32).toString('hex');
  const now = Timestamp.now();

  const doc: VerificationJobDocument = {
    jobId,
    sessionId: input.sessionId,
    jobTokenHash: hashToken(jobToken),
    status: 'pending',
    encryptedPrompts: input.encryptedPrompts,
    diffSnippet: input.diffSnippet,
    issueTitle: input.issueTitle,
    accumulatedTokens: input.accumulatedTokens,
    commitCount: input.commitCount,
    createdAt: now,
    updatedAt: now,
  };

  await jobs.doc(jobId).set(doc);
  return { jobId, jobToken };
}

export async function getJobAuthenticated(
  jobId: string,
  jobToken: string
): Promise<VerificationJobDocument | null> {
  const snap = await jobs.doc(jobId).get();
  if (!snap.exists) {
    return null;
  }
  const doc = snap.data() as VerificationJobDocument;
  if (doc.jobTokenHash !== hashToken(jobToken)) {
    return null;
  }
  return doc;
}

export function toJobPayload(doc: VerificationJobDocument): VerificationJobPayload {
  return {
    jobId: doc.jobId,
    sessionId: doc.sessionId,
    encryptedPrompts: doc.encryptedPrompts,
    diffSnippet: doc.diffSnippet,
    issueTitle: doc.issueTitle,
    accumulatedTokens: doc.accumulatedTokens,
    commitCount: doc.commitCount,
  };
}

export async function markJobRunning(jobId: string, teeVmName: string): Promise<void> {
  await jobs.doc(jobId).update({
    status: 'running',
    teeVmName,
    updatedAt: FieldValue.serverTimestamp(),
  });
}

export async function completeJob(jobId: string, result: VerificationResult): Promise<void> {
  // Purge the encrypted payload snapshot as soon as the job resolves;
  // only the score/audit metadata is retained for audit trails.
  await jobs.doc(jobId).update({
    status: 'completed',
    result,
    encryptedPrompts: [],
    updatedAt: FieldValue.serverTimestamp(),
  });
}

export async function failJob(jobId: string, reason: string): Promise<void> {
  await jobs.doc(jobId).update({
    status: 'failed',
    failureReason: reason,
    encryptedPrompts: [],
    updatedAt: FieldValue.serverTimestamp(),
  });
}

/**
 * Jobs still 'running'/'pending' whose last update is older than the cutoff —
 * their Confidential VM likely failed to boot or crashed before calling back.
 * Status filter only (no range clause) to avoid a composite index; age is
 * filtered in memory, which is fine at PoC job volumes.
 */
export async function listStaleJobs(maxAgeMs: number): Promise<VerificationJobDocument[]> {
  const cutoff = Date.now() - maxAgeMs;
  const snap = await jobs.where('status', 'in', ['pending', 'running']).get();
  return snap.docs
    .map((doc) => doc.data() as VerificationJobDocument)
    .filter((job) => job.updatedAt.toMillis() < cutoff);
}
