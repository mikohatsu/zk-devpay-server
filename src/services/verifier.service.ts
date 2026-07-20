// Verifier dispatcher — the single switch point between V1 and V2.
//
//   VERIFIER_MODE=http (V1): server-side decryption + synchronous HTTP call
//                            to the zk-devpay-verifier Cloud Run service.
//   VERIFIER_MODE=tee  (V2): zero server-side decryption. A one-shot
//                            Confidential Space VM pulls the job, decrypts
//                            inside the TEE, and calls back asynchronously.
//
// settlement.service.ts consumes only this module, so flipping the mode is
// a pure environment-variable change with no code edits.
import { config } from '../config';
import { VerificationResult } from '../types/session.types';
import { verifyPromptAlignmentHttp, VerifyAlignmentRequest } from './verifier.http';
import { createVerificationJob, markJobRunning } from './job.service';
import { launchTeeVerifierVm } from './verifier.tee';

export type { VerifyAlignmentRequest } from './verifier.http';

/** Discriminated result: V1 completes inline, V2 defers to the TEE callback. */
export type VerifierDispatch =
  | { mode: 'http'; result: VerificationResult }
  | { mode: 'tee'; jobId: string };

export interface TeeVerificationInput {
  sessionId: string;
  /** Still encrypted — only the TEE will ever see plaintext in V2. */
  encryptedPrompts: string[];
  diffSnippet: string;
  issueTitle: string;
  accumulatedTokens: number;
  commitCount: number;
}

/**
 * V1 path. Caller must have decrypted the prompts already.
 * Used only when config.verifierMode === 'http'.
 */
export async function runHttpVerification(
  input: VerifyAlignmentRequest
): Promise<VerificationResult> {
  return verifyPromptAlignmentHttp(input);
}

/**
 * V2 path. Persists the job and boots the Confidential Space VM.
 * The verification result arrives later via POST /api/internal/jobs/:jobId/result.
 */
export async function startTeeVerification(input: TeeVerificationInput): Promise<string> {
  const { jobId, jobToken } = await createVerificationJob({
    sessionId: input.sessionId,
    encryptedPrompts: input.encryptedPrompts,
    diffSnippet: input.diffSnippet,
    issueTitle: input.issueTitle,
    accumulatedTokens: input.accumulatedTokens,
    commitCount: input.commitCount,
  });

  const vmName = await launchTeeVerifierVm({ jobId, jobToken });
  await markJobRunning(jobId, vmName);

  return jobId;
}

export function isTeeMode(): boolean {
  return config.verifierMode === 'tee';
}
