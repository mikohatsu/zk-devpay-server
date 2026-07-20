// Internal routes — consumed ONLY by the V2 (TEE) verifier workload.
// Not used at all when VERIFIER_MODE=http.
//
// Auth model (PoC): a per-job one-time bearer token (x-job-token header)
// generated at job creation and injected into the TEE VM via tee-env-*
// metadata. Firestore stores only its SHA-256 hash.
// Production hardening: additionally verify the Confidential Space
// attestation token (OIDC) so only the pinned verifier image digest inside
// a genuine TEE can call these endpoints.
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import {
  completeJob,
  failJob,
  getJobAuthenticated,
  toJobPayload,
} from '../services/job.service';
import { getSession, updateSessionStatus } from '../services/session.service';
import { finalizeVerification } from '../services/settlement.service';
import { deleteTeeVerifierVm } from '../services/verifier.tee';
import { logger, truncateReason } from '../utils/logger';

const resultSchema = z.object({
  verificationScore: z.number().min(0).max(100),
  auditResult: z.enum(['clean', 'anomaly_detected']),
  reason: z.string().optional(),
});

const failureSchema = z.object({
  reason: z.string().min(1),
});

export const internalRouter = Router();

function requireJobToken(token: string | undefined): string {
  if (!token) {
    throw new AppError(401, 'Missing x-job-token header');
  }
  return token;
}

// Step 3 of the TEE lifecycle: the enclave pulls its job payload.
internalRouter.get(
  '/jobs/:jobId',
  asyncHandler(async (req, res) => {
    const token = requireJobToken(req.header('x-job-token'));
    const job = await getJobAuthenticated(req.params.jobId, token);
    if (!job) {
      throw new AppError(404, 'Job not found or token mismatch');
    }
    if (job.status !== 'running' && job.status !== 'pending') {
      throw new AppError(409, `Job already resolved: ${job.status}`);
    }
    logger.info('tee.job_pulled', { jobId: job.jobId, sessionId: job.sessionId });
    res.json(toJobPayload(job));
  })
);

// Step 4: the enclave posts its verification result. This resumes the
// settlement pipeline exactly where V1 would have continued inline.
internalRouter.post(
  '/jobs/:jobId/result',
  asyncHandler(async (req, res) => {
    const token = requireJobToken(req.header('x-job-token'));
    const job = await getJobAuthenticated(req.params.jobId, token);
    if (!job) {
      throw new AppError(404, 'Job not found or token mismatch');
    }
    if (job.status !== 'running' && job.status !== 'pending') {
      throw new AppError(409, `Job already resolved: ${job.status}`);
    }

    const verification = resultSchema.parse(req.body);

    logger.info('tee.result_received', {
      jobId: job.jobId,
      sessionId: job.sessionId,
      verificationScore: verification.verificationScore,
      auditResult: verification.auditResult,
    });

    const session = await getSession(job.sessionId);
    if (!session) {
      throw new AppError(404, 'Session not found for job');
    }

    // Shared tail: purge logs, then auto-settle or escalate to Slack.
    const outcome = await finalizeVerification(session, verification);
    await completeJob(job.jobId, verification);

    // Tear down the one-shot Confidential VM (best effort).
    if (job.teeVmName) {
      await deleteTeeVerifierVm(job.teeVmName, {
        jobId: job.jobId,
        sessionId: job.sessionId,
      });
    }

    res.json({ acknowledged: true, sessionStatus: outcome.status });
  })
);

// TEE workload reports an unrecoverable error so the session unblocks and
// the developer can retry settle.
internalRouter.post(
  '/jobs/:jobId/fail',
  asyncHandler(async (req, res) => {
    const token = requireJobToken(req.header('x-job-token'));
    const job = await getJobAuthenticated(req.params.jobId, token);
    if (!job) {
      throw new AppError(404, 'Job not found or token mismatch');
    }

    // Truncate before persisting/logging: the reason is a free-form upstream
    // error message and must stay bounded (and must never carry payloads).
    const reason = truncateReason(failureSchema.parse(req.body).reason);

    logger.error('tee.job_failed_reported', {
      jobId: job.jobId,
      sessionId: job.sessionId,
      reason,
    });

    await failJob(job.jobId, reason);
    // Unblock the session so the developer can retry settle.
    await updateSessionStatus(job.sessionId, 'active');

    if (job.teeVmName) {
      await deleteTeeVerifierVm(job.teeVmName, {
        jobId: job.jobId,
        sessionId: job.sessionId,
      });
    }

    res.json({ acknowledged: true });
  })
);
