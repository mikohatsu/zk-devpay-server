# zk-DevPay Employer Slack App Setup

Sends alerts to the employer Slack channel when AI verification fails.

## 1. Create the Slack app

1. Go to [Slack API Apps](https://api.slack.com/apps) → **Create New App** → **From an app manifest**
2. Select your workspace
3. Paste the contents of [`manifest.yaml`](./manifest.yaml)
4. Click **Create**

## 2. Issue a Bot Token

1. Open **OAuth & Permissions** → **Install to Workspace**
2. Copy the `xoxb-...` **Bot User OAuth Token** → set as `SLACK_BOT_TOKEN`

## 3. Configure the channel

1. Create a channel for alerts (e.g. `#zk-devpay-alerts`)
2. Invite the app: `/invite @zk-DevPay Alerts`
3. Copy the channel ID (channel details → bottom of the page) → set as `SLACK_CHANNEL_ID`

## 4. Server environment variables

```env
SLACK_BOT_TOKEN=xoxb-...
SLACK_CHANNEL_ID=C0123456789
```

Alternatively, use an Incoming Webhook:

```env
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
```

## 5. Alert trigger

When `POST /api/session/settle` returns a verification score below the threshold or `anomaly_detected`, the session moves to `pending_manual_review` and a Slack message is sent.

Employers can approve or reject via `POST /api/session/review` with the `x-employer-api-key` header.
