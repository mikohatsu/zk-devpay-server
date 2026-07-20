// Marketplace job lifecycle. Job status is the marketplace source of truth;
// the linked core session (coreSessionId) is the verification source of truth.
//
// draft -> open (escrow confirmed) -> assigned (developer accepts)
//   -> working (first client heartbeat) -> submitted -> verifying
//   -> completed | pending_review -> completed | rejected
import { Timestamp } from '@google-cloud/firestore';
import { db, jobsCol, submissionsCol } from './firestore';
import { AppError } from '../middleware/errorHandler';
import {
  coreGetSession,
  coreRegisterSession,
  coreReviewSession,
  coreSettleSession,
} from './core.client';
import { getUser } from './user.service';
import { recordPayout } from './payment.service';
import {
  JobDocument,
  JobStatus,
  SubmissionAttachment,
  SubmissionDocument,
} from '../types/web.types';
import { computePayoutUsdc, normalizeJobBudgets } from '../utils/billing';
import { errorFields, logger } from '../utils/logger';
import { usageStore } from './usage.store';

export async function getJob(jobId: string): Promise<JobDocument> {
  const snap = await jobsCol.doc(jobId).get();
  const doc = snap.data() as JobDocument | undefined;
  if (!doc) {
    throw new AppError(404, 'Job not found');
  }
  return doc;
}

async function updateJob(jobId: string, patch: Record<string, unknown>): Promise<void> {
  await jobsCol.doc(jobId).update({ ...patch, updatedAt: Timestamp.now() });
}

function assertStatus(job: JobDocument, allowed: JobStatus[], action: string): void {
  if (!allowed.includes(job.status)) {
    throw new AppError(409, `Cannot ${action} a job in status '${job.status}'`);
  }
}

function normalizeTechStack(tags: string[] | undefined): string[] {
  if (!tags?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t.slice(0, 32));
    if (out.length >= 12) break;
  }
  return out;
}

/** Point the core session at the developer's repo/issue before settle. */
async function syncCoreSessionGithub(
  sessionId: string,
  projectId: string,
  issueId: number
): Promise<void> {
  await db.collection('sessions').doc(sessionId).update({
    projectId,
    issueId,
    updatedAt: Timestamp.now(),
  });
}

// ---------------------------------------------------------------------------
// Employer actions
// ---------------------------------------------------------------------------

export async function createJob(
  employerId: string,
  input: {
    title: string;
    description: string;
    workBudgetUsdc: number;
    tokenRateUsdcPer1k?: number;
    tokenBudgetUsdc?: number;
    requireMetering?: boolean;
    /** @deprecated use workBudgetUsdc */
    budgetUsdc?: number;
    techStack?: string[];
    referenceLinks?: string[];
    employerAttachments?: SubmissionAttachment[];
  }
): Promise<JobDocument> {
  const workBudgetUsdc = input.workBudgetUsdc ?? input.budgetUsdc;
  if (workBudgetUsdc === undefined || !(workBudgetUsdc > 0)) {
    throw new AppError(400, 'workBudgetUsdc must be a positive number');
  }
  const tokenRateUsdcPer1k = Math.max(0, input.tokenRateUsdcPer1k ?? 0);
  const tokenBudgetUsdc = Math.max(0, input.tokenBudgetUsdc ?? 0);
  const budgetUsdc = Math.round((workBudgetUsdc + tokenBudgetUsdc) * 1_000_000) / 1_000_000;

  const ref = jobsCol.doc();
  const now = Timestamp.now();
  const doc: JobDocument = {
    jobId: ref.id,
    employerId,
    title: input.title,
    description: input.description,
    workBudgetUsdc,
    tokenRateUsdcPer1k,
    tokenBudgetUsdc,
    budgetUsdc,
    requireMetering: Boolean(input.requireMetering),
    techStack: normalizeTechStack(input.techStack),
    referenceLinks: (input.referenceLinks ?? []).filter(Boolean).slice(0, 10),
    employerAttachments: input.employerAttachments ?? [],
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
  await ref.set(doc);
  logger.info('job.created', {
    jobId: doc.jobId,
    employerId,
    workBudgetUsdc,
    tokenBudgetUsdc,
    budgetUsdc,
    techCount: doc.techStack.length,
  });
  return doc;
}

export async function openJob(jobId: string): Promise<void> {
  const job = await getJob(jobId);
  assertStatus(job, ['draft'], 'open');
  await updateJob(jobId, { status: 'open' });
  logger.info('job.opened', { jobId });
}

export async function cancelJob(jobId: string, employerId: string): Promise<JobDocument> {
  const job = await getJob(jobId);
  if (job.employerId !== employerId) {
    throw new AppError(403, 'Not the owner of this job');
  }
  assertStatus(job, ['draft', 'open'], 'cancel');
  await updateJob(jobId, { status: 'cancelled' });
  return getJob(jobId);
}

// ---------------------------------------------------------------------------
// Listing + search
// ---------------------------------------------------------------------------

export async function listJobs(filter: {
  status?: JobStatus;
  employerId?: string;
  developerId?: string;
  q?: string;
  tech?: string[];
}): Promise<JobDocument[]> {
  let query: FirebaseFirestore.Query = jobsCol;
  if (filter.status) {
    query = query.where('status', '==', filter.status);
  }
  if (filter.employerId) {
    query = query.where('employerId', '==', filter.employerId);
  }
  if (filter.developerId) {
    query = query.where('assignedDeveloperId', '==', filter.developerId);
  }
  const snap = await query.get();
  let jobs = snap.docs.map((doc) => doc.data() as JobDocument);

  const q = filter.q?.trim().toLowerCase();
  if (q) {
    jobs = jobs.filter((job) => {
      const hay = [
        job.title,
        job.description,
        ...(job.techStack ?? []),
        ...(job.referenceLinks ?? []),
        job.githubRepo ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  const techs = (filter.tech ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (techs.length) {
    jobs = jobs.filter((job) => {
      const labels = (job.techStack ?? []).map((t) => t.toLowerCase());
      return techs.every((t) => labels.some((l) => l.includes(t) || t.includes(l)));
    });
  }

  return jobs.sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
}

// ---------------------------------------------------------------------------
// Developer actions
// ---------------------------------------------------------------------------

export async function acceptJob(jobId: string, developerId: string): Promise<JobDocument> {
  await jobsCol.firestore.runTransaction(async (tx) => {
    const snap = await tx.get(jobsCol.doc(jobId));
    const job = snap.data() as JobDocument | undefined;
    if (!job) {
      throw new AppError(404, 'Job not found');
    }
    assertStatus(job, ['open'], 'accept');
    tx.update(jobsCol.doc(jobId), {
      status: 'assigned',
      assignedDeveloperId: developerId,
      updatedAt: Timestamp.now(),
    });
  });
  logger.info('job.accepted', { jobId, developerId });
  return getJob(jobId);
}

/**
 * Registers a core E2EE session. GitHub repo/issue are optional here — a
 * placeholder is used until the developer submits delivery metadata.
 */
export async function startJob(
  jobId: string,
  developerId: string,
  input?: { githubRepo?: string; issueId?: number }
): Promise<{ job: JobDocument; deepLink: string }> {
  const job = await getJob(jobId);
  if (job.assignedDeveloperId !== developerId) {
    throw new AppError(403, 'Job is not assigned to you');
  }
  assertStatus(job, ['assigned'], 'start');

  const developer = await getUser(developerId);
  if (!developer.walletAddress) {
    throw new AppError(400, 'Register a wallet address on My Page first');
  }
  const mode = developer.meteringMode ?? 'off';
  if (job.requireMetering && mode === 'off') {
    throw new AppError(
      403,
      'This job requires AI metering — set metering to basic or deep on My Page / the client'
    );
  }

  if (!job.coreSessionId) {
    const projectId = input?.githubRepo || job.githubRepo || `pending/${jobId.slice(0, 12)}`;
    const issueId = input?.issueId ?? job.issueId ?? 1;
    const budgets = normalizeJobBudgets(job);
    // Mirror job commercial terms onto the core session. allowEmptyLogs is
    // the inverse of requireMetering: work-only jobs may settle with 0 logs.
    const core = await coreRegisterSession({
      developerWallet: developer.walletAddress,
      projectId,
      issueId,
      workBudgetUsdc: budgets.workBudgetUsdc,
      tokenRateUsdcPer1k: budgets.tokenRateUsdcPer1k,
      tokenBudgetUsdc: budgets.tokenBudgetUsdc,
      allowEmptyLogs: !job.requireMetering,
    });
    const patch: Record<string, unknown> = {
      coreSessionId: core.sessionId,
      rsaPublicKeyPem: core.rsaPublicKey,
      workStartedAt: Timestamp.now(),
    };
    // Work-only path: mark working without waiting for a client heartbeat.
    if (mode === 'off') {
      patch.status = 'working';
    }
    if (input?.githubRepo) patch.githubRepo = input.githubRepo;
    if (input?.issueId) patch.issueId = input.issueId;
    await updateJob(jobId, patch);
    logger.info('job.core_session_registered', { jobId, coreSessionId: core.sessionId, meteringMode: mode });
  } else if (!job.workStartedAt) {
    const patch: Record<string, unknown> = { workStartedAt: Timestamp.now() };
    if (mode === 'off' && job.status === 'assigned') {
      patch.status = 'working';
    }
    await updateJob(jobId, patch);
  }

  return {
    job: await getJob(jobId),
    deepLink: `zkdevpay://start?job=${jobId}`,
  };
}

/** First usage heartbeat flips assigned -> working. */
export async function touchWorking(jobId: string): Promise<void> {
  const job = await getJob(jobId);
  if (job.status === 'assigned') {
    const patch: Record<string, unknown> = { status: 'working' };
    if (!job.workStartedAt) {
      patch.workStartedAt = Timestamp.now();
    }
    await updateJob(jobId, patch);
    logger.info('job.working', { jobId });
  }
}

// ---------------------------------------------------------------------------
// Submission + verification orchestration
// ---------------------------------------------------------------------------

export async function submitJob(
  jobId: string,
  developerId: string,
  input: {
    gitUrl?: string;
    githubRepo?: string;
    issueId?: number;
    note?: string;
    attachments: SubmissionAttachment[];
  }
): Promise<{ job: JobDocument; submission: SubmissionDocument }> {
  const job = await getJob(jobId);
  if (job.assignedDeveloperId !== developerId) {
    throw new AppError(403, 'Job is not assigned to you');
  }
  assertStatus(job, ['working', 'assigned', 'submitted'], 'submit');
  if (!job.coreSessionId) {
    throw new AppError(409, 'Start work before submitting (no core session)');
  }

  const hasDelivery =
    Boolean(input.gitUrl) || Boolean(input.githubRepo) || input.attachments.length > 0;
  if (!hasDelivery) {
    throw new AppError(400, 'Provide a git URL, GitHub repo, or at least one attachment');
  }

  const ref = submissionsCol.doc();
  const submission: SubmissionDocument = {
    submissionId: ref.id,
    jobId,
    developerId,
    ...(input.gitUrl ? { gitUrl: input.gitUrl } : {}),
    ...(input.githubRepo ? { githubRepo: input.githubRepo } : {}),
    ...(input.issueId ? { issueId: input.issueId } : {}),
    ...(input.note ? { note: input.note } : {}),
    attachments: input.attachments,
    submittedAt: Timestamp.now(),
  };
  await ref.set(submission);

  const jobPatch: Record<string, unknown> = { status: 'submitted', verifyError: null };
  if (input.githubRepo) jobPatch.githubRepo = input.githubRepo;
  if (input.issueId) jobPatch.issueId = input.issueId;
  await updateJob(jobId, jobPatch);

  const projectId = input.githubRepo || job.githubRepo;
  const issueId = input.issueId ?? job.issueId;
  if (projectId && issueId && job.coreSessionId) {
    try {
      await syncCoreSessionGithub(job.coreSessionId, projectId, issueId);
    } catch (error) {
      logger.warn('job.core_session_github_sync_failed', {
        jobId,
        ...errorFields(error),
      });
    }
  }

  logger.info('job.submitted', {
    jobId,
    submissionId: submission.submissionId,
    attachmentCount: input.attachments.length,
    hasGitUrl: Boolean(input.gitUrl),
    githubRepo: input.githubRepo,
  });

  return { job: await getJob(jobId), submission };
}

/**
 * Triggers core settle. V1 resolves synchronously; V2 (TEE) returns
 * 'processing' and the outcome is reconciled by reconcileVerification()
 * whenever the job is read.
 */
export async function startVerification(jobId: string, actorId: string): Promise<JobDocument> {
  const job = await getJob(jobId);
  if (job.assignedDeveloperId !== actorId && job.employerId !== actorId) {
    throw new AppError(403, 'Not a participant of this job');
  }
  assertStatus(job, ['submitted'], 'verify');
  if (!job.coreSessionId) {
    throw new AppError(409, 'No core session linked to this job');
  }

  await updateJob(jobId, { status: 'verifying', verifyError: null });

  try {
    const result = await coreSettleSession(job.coreSessionId);
    if (result.status === 'settled') {
      await applyVerificationOutcome(job, {
        outcome: 'completed',
        verificationScore: result.verificationScore,
        auditResult: result.auditResult,
        transactionHash: result.transactionHash,
      });
    } else if (result.status === 'pending_manual_review') {
      await updateJob(jobId, {
        status: 'pending_review',
        verificationScore: result.verificationScore,
        auditResult: result.auditResult,
        reviewReason: result.reason,
      });
    }
  } catch (error) {
    await updateJob(jobId, {
      status: 'submitted',
      verifyError: error instanceof Error ? error.message : String(error),
    });
    logger.error('job.verify_start_failed', { jobId, ...errorFields(error) });
  }

  return getJob(jobId);
}

export async function reconcileVerification(job: JobDocument): Promise<JobDocument> {
  if (job.status !== 'verifying' || !job.coreSessionId) {
    return job;
  }

  try {
    const session = await coreGetSession(job.coreSessionId);
    if (session.status === 'settled') {
      await applyVerificationOutcome(job, {
        outcome: 'completed',
        verificationScore: session.verificationScore,
        auditResult: session.auditResult,
        transactionHash: session.transactionHash,
      });
      return getJob(job.jobId);
    }
    if (session.status === 'pending_manual_review') {
      await updateJob(job.jobId, {
        status: 'pending_review',
        verificationScore: session.verificationScore,
        auditResult: session.auditResult,
        reviewReason: session.reason,
      });
      return getJob(job.jobId);
    }
    if (session.status === 'active') {
      await updateJob(job.jobId, {
        status: 'submitted',
        verifyError: 'Verification did not complete (TEE job failed); please retry',
      });
      return getJob(job.jobId);
    }
  } catch (error) {
    logger.warn('job.reconcile_failed', { jobId: job.jobId, ...errorFields(error) });
  }
  return job;
}

async function applyVerificationOutcome(
  job: JobDocument,
  input: {
    outcome: 'completed';
    verificationScore?: number;
    auditResult?: 'clean' | 'anomaly_detected';
    transactionHash?: string;
  }
): Promise<void> {
  await updateJob(job.jobId, {
    status: 'completed',
    verificationScore: input.verificationScore ?? null,
    auditResult: input.auditResult ?? null,
    transactionHash: input.transactionHash ?? null,
  });
  if (input.transactionHash && job.assignedDeveloperId) {
    const live = await usageStore.get(job.jobId);
    const tokens =
      live?.totalTokens ??
      job.lastUsageSync?.totalTokens ??
      0;
    const amountUsdc = computePayoutUsdc(job, tokens);
    await recordPayout({
      jobId: job.jobId,
      employerId: job.employerId,
      developerId: job.assignedDeveloperId,
      amountUsdc,
      solanaSignature: input.transactionHash,
    });
  }
  logger.info('job.completed', {
    jobId: job.jobId,
    verificationScore: input.verificationScore,
    hasPayout: Boolean(input.transactionHash),
  });
}

export async function reviewJob(
  jobId: string,
  employerId: string,
  action: 'approve' | 'reject'
): Promise<JobDocument> {
  const job = await getJob(jobId);
  if (job.employerId !== employerId) {
    throw new AppError(403, 'Not the owner of this job');
  }
  assertStatus(job, ['pending_review'], 'review');
  if (!job.coreSessionId) {
    throw new AppError(409, 'No core session linked to this job');
  }

  const result = await coreReviewSession(job.coreSessionId, action);
  if (action === 'approve') {
    await applyVerificationOutcome(job, {
      outcome: 'completed',
      verificationScore: job.verificationScore,
      auditResult: job.auditResult,
      transactionHash: result.transactionHash,
    });
  } else {
    await updateJob(jobId, { status: 'rejected' });
    logger.info('job.rejected', { jobId });
  }
  return getJob(jobId);
}

export async function listSubmissions(jobId: string): Promise<SubmissionDocument[]> {
  const snap = await submissionsCol.where('jobId', '==', jobId).get();
  return snap.docs
    .map((doc) => doc.data() as SubmissionDocument)
    .sort((a, b) => b.submittedAt.toMillis() - a.submittedAt.toMillis());
}
