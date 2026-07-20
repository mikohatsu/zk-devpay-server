// Regression tests for the settlement tail shared by V1 (inline) and V2
// (TEE callback): finalizeVerification must purge logs, then pay or
// escalate, and must never double-pay when post-payment writes fail.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/session.service', () => ({
  getSession: vi.fn(),
  listEncryptedLogs: vi.fn(),
  markSessionProcessing: vi.fn(),
  purgeEncryptedLogs: vi.fn().mockResolvedValue(undefined),
  updateSessionStatus: vi.fn().mockResolvedValue(undefined),
  appendEncryptedLog: vi.fn(),
  createSession: vi.fn(),
}));
vi.mock('../services/solana.service', () => ({
  transferUsdcToDeveloper: vi.fn().mockResolvedValue('TX_SIGNATURE_BASE58'),
}));
vi.mock('../services/slack.service', () => ({
  notifyVerificationFailure: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../services/verifier.service', () => ({
  isTeeMode: vi.fn(() => false),
  runHttpVerification: vi.fn(),
  startTeeVerification: vi.fn(),
}));
vi.mock('../services/github.service', () => ({
  fetchIssueContext: vi.fn(),
}));
vi.mock('../services/secretManager.service', () => ({
  getSessionPrivateKey: vi.fn(),
  storeSessionPrivateKey: vi.fn(),
}));

import { finalizeVerification } from '../services/settlement.service';
import {
  purgeEncryptedLogs,
  updateSessionStatus,
} from '../services/session.service';
import { transferUsdcToDeveloper } from '../services/solana.service';
import { notifyVerificationFailure } from '../services/slack.service';
import { SessionDocument } from '../types/session.types';

const session = {
  sessionId: 'sess_test123',
  developerWallet: 'DevWallet1111111111111111111111111111111111',
  projectId: 'owner/repo',
  issueId: 1,
  accumulatedTokens: 1000,
  status: 'processing',
} as SessionDocument;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updateSessionStatus).mockResolvedValue(undefined);
});

describe('finalizeVerification', () => {
  it('escalates low scores: purges logs, sets pending_manual_review, notifies Slack', async () => {
    const result = await finalizeVerification(session, {
      verificationScore: 42,
      auditResult: 'anomaly_detected',
      reason: 'mismatch',
    });

    expect(result.status).toBe('pending_manual_review');
    expect(purgeEncryptedLogs).toHaveBeenCalledWith('sess_test123');
    expect(updateSessionStatus).toHaveBeenCalledWith(
      'sess_test123',
      'pending_manual_review',
      expect.objectContaining({ verificationScore: 42 })
    );
    expect(notifyVerificationFailure).toHaveBeenCalledOnce();
    expect(transferUsdcToDeveloper).not.toHaveBeenCalled();
  });

  it('commits the status transition BEFORE notifying Slack (H2 ordering)', async () => {
    await finalizeVerification(session, {
      verificationScore: 10,
      auditResult: 'anomaly_detected',
    });

    const statusOrder = vi.mocked(updateSessionStatus).mock.invocationCallOrder[0];
    const notifyOrder = vi.mocked(notifyVerificationFailure).mock.invocationCallOrder[0];
    expect(statusOrder).toBeLessThan(notifyOrder);
  });

  it('auto-settles high scores with the on-chain signature', async () => {
    const result = await finalizeVerification(session, {
      verificationScore: 96,
      auditResult: 'clean',
    });

    expect(result.status).toBe('settled');
    expect(result).toMatchObject({ transactionHash: 'TX_SIGNATURE_BASE58' });
    expect(transferUsdcToDeveloper).toHaveBeenCalledOnce();
    expect(notifyVerificationFailure).not.toHaveBeenCalled();
  });

  it('does not throw (and does not enable double payment) when the status write fails after payment (H3)', async () => {
    vi.mocked(updateSessionStatus).mockRejectedValueOnce(new Error('firestore down'));

    const result = await finalizeVerification(session, {
      verificationScore: 96,
      auditResult: 'clean',
    });

    // Payment already happened, so the caller still gets the settled result
    // with the signature; the mismatch is reported via a CRITICAL log.
    expect(result.status).toBe('settled');
    expect(transferUsdcToDeveloper).toHaveBeenCalledOnce();
  });
});
