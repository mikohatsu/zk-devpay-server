import { config, isSlackConfigured } from '../config';
import { logger, maskWallet } from '../utils/logger';

export interface VerificationFailureAlert {
  sessionId: string;
  projectId: string;
  issueId: number;
  developerWallet: string;
  verificationScore: number;
  reason?: string;
  accumulatedTokens: number;
}

function buildBlocks(alert: VerificationFailureAlert) {
  return [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: 'zk-DevPay: AI Verification Failed',
        emoji: true,
      },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Session*\n\`${alert.sessionId}\`` },
        { type: 'mrkdwn', text: `*Score*\n${alert.verificationScore}/100` },
        { type: 'mrkdwn', text: `*Project*\n${alert.projectId}` },
        { type: 'mrkdwn', text: `*Issue*\n#${alert.issueId}` },
        { type: 'mrkdwn', text: `*Tokens*\n${alert.accumulatedTokens}` },
        {
          // Masked: full wallet addresses are not exposed to everyone in the channel.
          type: 'mrkdwn',
          text: `*Developer Wallet*\n\`${maskWallet(alert.developerWallet)}\``,
        },
      ],
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Reason:* ${alert.reason ?? 'Anomaly detected during AI verification.'}`,
      },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: 'Manual review required. Use `POST /api/session/review` with employer API key.',
        },
      ],
    },
  ];
}

async function postViaBotToken(alert: VerificationFailureAlert): Promise<void> {
  const response = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.slackBotToken}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      channel: config.slackChannelId,
      text: `zk-DevPay verification failed for session ${alert.sessionId}`,
      blocks: buildBlocks(alert),
    }),
  });

  const payload = (await response.json()) as { ok: boolean; error?: string };
  if (!payload.ok) {
    throw new Error(`Slack API error: ${payload.error ?? 'unknown'}`);
  }
}

async function postViaWebhook(alert: VerificationFailureAlert): Promise<void> {
  const response = await fetch(config.slackWebhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: `zk-DevPay verification failed for session ${alert.sessionId}`,
      blocks: buildBlocks(alert),
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Slack webhook error (${response.status}): ${body}`);
  }
}

/**
 * Best-effort employer alert. NEVER throws: a Slack outage must not corrupt
 * the settlement pipeline (the session status transition has already been
 * committed by the time this is called). Failures are logged at ERROR for
 * alerting instead.
 */
export async function notifyVerificationFailure(
  alert: VerificationFailureAlert
): Promise<void> {
  if (!isSlackConfigured()) {
    logger.warn('slack.not_configured', { sessionId: alert.sessionId });
    return;
  }

  try {
    if (config.slackBotToken && config.slackChannelId) {
      await postViaBotToken(alert);
    } else {
      await postViaWebhook(alert);
    }
    logger.info('slack.alert_sent', {
      sessionId: alert.sessionId,
      verificationScore: alert.verificationScore,
    });
  } catch (error) {
    logger.error('slack.alert_failed', {
      sessionId: alert.sessionId,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
}
