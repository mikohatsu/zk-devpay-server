// Regression test for H2: a Slack outage must never propagate into the
// settlement pipeline (it previously reverted already-finalized sessions
// whose logs were purged, making them permanently unsettleable).
import { beforeAll, describe, expect, it, vi } from 'vitest';

beforeAll(() => {
  // Configure Slack via webhook BEFORE the config module is imported.
  process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.test/services/T/B/x';
});

describe('notifyVerificationFailure', () => {
  it('resolves (never throws) when the Slack API is down', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    const { notifyVerificationFailure } = await import('../services/slack.service');

    await expect(
      notifyVerificationFailure({
        sessionId: 'sess_test123',
        projectId: 'owner/repo',
        issueId: 1,
        developerWallet: 'DevWallet1111111111111111111111111111111111',
        verificationScore: 42,
        reason: 'mismatch',
        accumulatedTokens: 1000,
      })
    ).resolves.toBeUndefined();
  });

  it('resolves when Slack responds with an API error payload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        text: async () => 'internal_error',
        json: async () => ({ ok: false, error: 'internal_error' }),
      })
    );

    const { notifyVerificationFailure } = await import('../services/slack.service');

    await expect(
      notifyVerificationFailure({
        sessionId: 'sess_test456',
        projectId: 'owner/repo',
        issueId: 2,
        developerWallet: 'DevWallet1111111111111111111111111111111111',
        verificationScore: 30,
        accumulatedTokens: 500,
      })
    ).resolves.toBeUndefined();
  });
});
