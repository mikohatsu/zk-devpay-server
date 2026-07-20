// Settlement pipeline. Supports both verifier modes behind one API:
//
//   V1 (VERIFIER_MODE=http): settle -> decrypt on server -> HTTP verifier
//                            -> finalizeVerification() inline -> sync response.
//   V2 (VERIFIER_MODE=tee):  settle -> snapshot job -> boot Confidential VM
//                            -> respond 'processing' -> TEE posts result to
//                            /api/internal -> finalizeVerification() there.
//
// finalizeVerification() is the shared tail (purge -> pay or escalate), so
// both modes converge on identical settlement behavior.
import { randomBytes } from 'crypto';
import { AppError } from '../middleware/errorHandler';
import { assertSettleConfig, config } from '../config';
import { decryptPromptLogs } from './crypto.service';
import { fetchIssueContext } from './github.service';
import { getSessionPrivateKey } from './secretManager.service';
import {
  getSession,
  listEncryptedLogs,
  markSessionProcessing,
  purgeEncryptedLogs,
  updateSessionStatus,
} from './session.service';
import { transferUsdcToDeveloper } from './solana.service';
import { notifyVerificationFailure } from './slack.service';
import { isTeeMode, runHttpVerification, startTeeVerification } from './verifier.service';
import {
  SessionDocument,
  SettleResponse,
  VerificationResult,
} from '../types/session.types';
import { errorFields, logger, maskWallet } from '../utils/logger';

export function generateSessionId(): string {
  return `sess_${randomBytes(8).toString('hex')}`;
}

function shouldAutoSettle(result: VerificationResult): boolean {
  return (
    result.verificationScore >= config.verificationPassThreshold &&
    result.auditResult === 'clean'
  );
}

export async function settleSession(sessionId: string): Promise<SettleResponse> {
  assertSettleConfig();

  const session = await getSession(sessionId);
  if (!session) {
    throw new AppError(404, 'Session not found');
  }

  if (session.status === 'settled' || session.status === 'pending_manual_review') {
    throw new AppError(409, `Session already finalized with status: ${session.status}`);
  }

  const canProcess = await markSessionProcessing(sessionId);
  if (!canProcess) {
    const latest = await getSession(sessionId);
    throw new AppError(409, `Session already finalized with status: ${latest?.status}`);
  }

  logger.info('settle.started', { sessionId, verifierMode: config.verifierMode });

  try {
    const encryptedLogs = await listEncryptedLogs(sessionId);
    if (encryptedLogs.length === 0) {
      throw new AppError(400, 'No encrypted logs found for session');
    }
    logger.info('settle.logs_loaded', { sessionId, logCount: encryptedLogs.length });

    const encryptedPrompts = encryptedLogs.map((log) => log.encryptedPrompt);
    const githubContext = await fetchIssueContext(session.projectId, session.issueId);
    logger.info('settle.github_context_loaded', {
      sessionId,
      commitCount: githubContext.commitCount,
      diffChars: githubContext.diffSnippet.length,
    });

    // ------------------------------------------------------------------
    // V2 (TEE) branch: hand off to a one-shot Confidential Space VM.
    // The server NEVER decrypts in this mode; the private key is read and
    // used only inside the enclave. Response is async — clients poll
    // GET /api/session/:sessionId until settled / pending_manual_review.
    // ------------------------------------------------------------------
    if (isTeeMode()) {
      const jobId = await startTeeVerification({
        sessionId,
        encryptedPrompts,
        diffSnippet: githubContext.diffSnippet,
        issueTitle: githubContext.issueTitle,
        accumulatedTokens: session.accumulatedTokens,
        commitCount: githubContext.commitCount,
      });

      logger.info('settle.tee_job_launched', { sessionId, jobId });

      return {
        sessionId,
        status: 'processing',
        verifierMode: 'tee',
        jobId,
        message:
          'Verification is running inside a Confidential Space TEE. Poll GET /api/session/:sessionId for the result.',
      };
    }

    // ------------------------------------------------------------------
    // V1 (http) branch: decrypt in server memory, call the Cloud Run
    // verifier synchronously, then finalize inline.
    // ------------------------------------------------------------------
    const privateKeyPem = await getSessionPrivateKey(sessionId);
    const decryptedPrompts = decryptPromptLogs(privateKeyPem, encryptedPrompts);
    // Counts only — never log decrypted content.
    logger.info('settle.decrypted', { sessionId, promptCount: decryptedPrompts.length });

    const verification = await runHttpVerification({
      decryptedPrompts,
      diffSnippet: githubContext.diffSnippet,
      issueTitle: githubContext.issueTitle,
      accumulatedTokens: session.accumulatedTokens,
      commitCount: githubContext.commitCount,
    });

    // Drop plaintext references immediately after verification.
    decryptedPrompts.length = 0;

    logger.info('settle.verified', {
      sessionId,
      verificationScore: verification.verificationScore,
      auditResult: verification.auditResult,
    });

    return await finalizeVerification(session, verification);
  } catch (error) {
    // Revert so the developer can retry settle. (V2: only reached when job
    // creation / VM boot request fails — the TEE callback path has its own
    // failure handling in internal.routes.ts.)
    logger.error('settle.failed', { sessionId, ...errorFields(error) });
    await updateSessionStatus(sessionId, 'active');
    logger.info('settle.session_reverted_active', { sessionId });
    throw error;
  }
}

/**
 * Shared settlement tail for BOTH verifier modes.
 * V1 calls this inline from settleSession; V2 calls it from the
 * /api/internal/jobs/:jobId/result callback once the TEE reports back.
 */
export async function finalizeVerification(
  session: SessionDocument,
  verification: VerificationResult
): Promise<SettleResponse> {
  const { sessionId } = session;

  // Privacy guarantee: encrypted logs are purged the moment verification
  // resolves, regardless of pass/fail.
  await purgeEncryptedLogs(sessionId);
  logger.info('settle.logs_purged', { sessionId });

  if (shouldAutoSettle(verification)) {
    const transactionHash = await transferUsdcToDeveloper(session.developerWallet);

    try {
      await updateSessionStatus(sessionId, 'settled', {
        verificationScore: verification.verificationScore,
        auditResult: verification.auditResult,
        transactionHash,
        reviewReason: verification.reason,
      });
    } catch (error) {
      // Money has already moved on-chain. Do NOT rethrow: the outer catch
      // would revert the session to 'active' and a retry would pay twice.
      // The session stays 'processing' (settle retries are rejected with 409)
      // and this CRITICAL log carries the signature for manual reconciliation.
      logger.critical('settle.status_update_failed_after_payment', {
        sessionId,
        transactionHash,
        recipient: maskWallet(session.developerWallet),
        ...errorFields(error),
      });
    }

    logger.info('settle.settled', {
      sessionId,
      verificationScore: verification.verificationScore,
      transactionHash,
    });

    return {
      sessionId,
      status: 'settled',
      verificationScore: verification.verificationScore,
      auditResult: verification.auditResult,
      transactionHash,
    };
  }

  await updateSessionStatus(sessionId, 'pending_manual_review', {
    verificationScore: verification.verificationScore,
    auditResult: verification.auditResult,
    reviewReason: verification.reason,
  });

  logger.info('settle.escalated', {
    sessionId,
    verificationScore: verification.verificationScore,
    auditResult: verification.auditResult,
  });

  // Best-effort notification (never throws — see slack.service.ts). The
  // status transition above is already committed, so a Slack outage cannot
  // corrupt the pipeline state.
  await notifyVerificationFailure({
    sessionId,
    projectId: session.projectId,
    issueId: session.issueId,
    developerWallet: session.developerWallet,
    verificationScore: verification.verificationScore,
    reason: verification.reason,
    accumulatedTokens: session.accumulatedTokens,
  });

  return {
    sessionId,
    status: 'pending_manual_review',
    verificationScore: verification.verificationScore,
    auditResult: verification.auditResult,
    reason:
      verification.reason ??
      'Token consumption is highly disproportionate to the actual GitHub code diff changes generated.',
  };
}

export async function reviewSession(
  sessionId: string,
  action: 'approve' | 'reject'
): Promise<Record<string, unknown>> {
  const session = await getSession(sessionId);
  if (!session) {
    throw new AppError(404, 'Session not found');
  }

  if (session.status !== 'pending_manual_review') {
    throw new AppError(409, `Session is not pending manual review: ${session.status}`);
  }

  if (action === 'reject') {
    await updateSessionStatus(sessionId, 'rejected');
    logger.info('review.rejected', { sessionId });
    return {
      sessionId,
      status: 'rejected',
    };
  }

  const transactionHash = await transferUsdcToDeveloper(session.developerWallet);

  try {
    await updateSessionStatus(sessionId, 'settled', { transactionHash });
  } catch (error) {
    // Same double-payment guard as finalizeVerification: payment succeeded,
    // so surface a CRITICAL with the signature instead of failing the request.
    logger.critical('review.status_update_failed_after_payment', {
      sessionId,
      transactionHash,
      recipient: maskWallet(session.developerWallet),
      ...errorFields(error),
    });
  }

  logger.info('review.approved', { sessionId, transactionHash });

  return {
    sessionId,
    status: 'settled',
    transactionHash,
  };
}

export async function registerSession(input: {
  developerWallet: string;
  projectId: string;
  issueId: number;
}): Promise<{ sessionId: string; rsaPublicKey: string; status: SessionDocument['status'] }> {
  const { createSession } = await import('./session.service');
  const { storeSessionPrivateKey } = await import('./secretManager.service');
  const { generateRsaKeyPair } = await import('./crypto.service');

  const sessionId = generateSessionId();
  const keyPair = generateRsaKeyPair();
  await storeSessionPrivateKey(sessionId, keyPair.privateKeyPem);
  await createSession({
    sessionId,
    developerWallet: input.developerWallet,
    projectId: input.projectId,
    issueId: input.issueId,
    rsaPublicKeyPem: keyPair.publicKeyPem,
  });

  logger.info('session.registered', {
    sessionId,
    projectId: input.projectId,
    issueId: input.issueId,
    developerWallet: maskWallet(input.developerWallet),
  });

  return {
    sessionId,
    rsaPublicKey: keyPair.publicKeyPem,
    status: 'active',
  };
}
