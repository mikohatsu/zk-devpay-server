// Stale TEE job sweeper — V2 (VERIFIER_MODE=tee) only.
//
// Failure mode it covers: the Compute insert was accepted but the
// Confidential VM never called back (quota exhausted, image pull failure,
// workload crash before /fail). Without this, the job stays 'running' and
// the session stays 'processing' forever, invisibly.
//
// Every sweep emits structured logs so stuck pipelines are alertable:
//   jsonPayload.event="tee.job_timed_out"
//
// Note: an in-process interval is a PoC trade-off; it only runs while a
// Cloud Run instance is alive. For production, trigger the same sweep from
// Cloud Scheduler instead (the logic below is reusable as-is).
import { config } from '../config';
import { failJob, listStaleJobs } from './job.service';
import { updateSessionStatus } from './session.service';
import { deleteTeeVerifierVm } from './verifier.tee';
import { errorFields, logger } from '../utils/logger';

const SWEEP_INTERVAL_MS = 60_000;

export async function sweepStaleJobs(): Promise<void> {
  const maxAgeMs = config.tee.jobTimeoutMinutes * 60_000;
  const staleJobs = await listStaleJobs(maxAgeMs);

  for (const job of staleJobs) {
    logger.error('tee.job_timed_out', {
      jobId: job.jobId,
      sessionId: job.sessionId,
      status: job.status,
      ageMinutes: Math.round((Date.now() - job.updatedAt.toMillis()) / 60_000),
      teeVmName: job.teeVmName,
    });

    try {
      await failJob(job.jobId, `Timed out after ${config.tee.jobTimeoutMinutes} minutes`);
      // Unblock the session so the developer can retry settle.
      await updateSessionStatus(job.sessionId, 'active');
      if (job.teeVmName) {
        await deleteTeeVerifierVm(job.teeVmName, {
          jobId: job.jobId,
          sessionId: job.sessionId,
        });
      }
      logger.info('tee.job_swept', { jobId: job.jobId, sessionId: job.sessionId });
    } catch (error) {
      logger.error('tee.job_sweep_failed', {
        jobId: job.jobId,
        sessionId: job.sessionId,
        ...errorFields(error),
      });
    }
  }
}

export function startJobSweeper(): void {
  logger.info('tee.job_sweeper_started', {
    intervalMs: SWEEP_INTERVAL_MS,
    timeoutMinutes: config.tee.jobTimeoutMinutes,
  });

  const timer = setInterval(() => {
    sweepStaleJobs().catch((error) => {
      logger.error('tee.job_sweeper_error', errorFields(error));
    });
  }, SWEEP_INTERVAL_MS);

  // Do not keep the process alive just for the sweeper.
  timer.unref();
}
