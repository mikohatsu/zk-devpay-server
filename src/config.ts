// Load .env for local development (no-op when the file is absent, e.g. on
// Cloud Run where env vars come from the service configuration).
import 'dotenv/config';

function optionalEnv(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

function optionalNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) {
    throw new Error(`Environment variable ${name} must be a number`);
  }
  return parsed;
}

/**
 * Verifier execution mode switch (V1 <-> V2).
 *
 * - 'http' (V1): synchronous call to the zk-devpay-verifier Cloud Run service.
 *   The SERVER decrypts prompts in memory and sends plaintext over HTTPS.
 * - 'tee'  (V2): per-request one-shot Confidential Space VM. The server never
 *   decrypts; the TEE workload pulls the job, decrypts inside the enclave,
 *   verifies with Gemini, and posts the result back to /api/internal.
 *
 * Switching is a pure config change: set VERIFIER_MODE=tee plus the TEE_*
 * variables below. No code changes required.
 */
export type VerifierMode = 'http' | 'tee';

function parseVerifierMode(): VerifierMode {
  const raw = optionalEnv('VERIFIER_MODE', 'http');
  if (raw !== 'http' && raw !== 'tee') {
    throw new Error(`VERIFIER_MODE must be 'http' or 'tee', got: ${raw}`);
  }
  return raw;
}

export const config = {
  port: optionalNumber('PORT', 8080),
  nodeEnv: optionalEnv('NODE_ENV', 'development'),
  gcpProjectId: optionalEnv('GCP_PROJECT_ID', ''),
  firestoreDatabaseId: optionalEnv('FIRESTORE_DATABASE_ID', '(default)'),
  localSecretsDir: process.env.LOCAL_SECRETS_DIR,

  // --- Verifier switch (V1 http / V2 tee) ---
  verifierMode: parseVerifierMode(),
  // V1 only: URL of the zk-devpay-verifier Cloud Run service.
  verifierServiceUrl: optionalEnv('VERIFIER_SERVICE_URL', 'http://localhost:8090'),
  verificationPassThreshold: optionalNumber('VERIFICATION_PASS_THRESHOLD', 80),

  // V2 (TEE) only: public base URL of THIS server, reachable from the TEE VM.
  // The TEE workload uses it to pull jobs and post results back.
  serverPublicUrl: process.env.SERVER_PUBLIC_URL ?? '',

  // V2 (TEE) only: Confidential Space VM launch parameters.
  tee: {
    zone: optionalEnv('TEE_ZONE', 'asia-northeast3-a'),
    // AMD SEV requires an N2D/C2D/C3D machine family.
    machineType: optionalEnv('TEE_MACHINE_TYPE', 'n2d-standard-2'),
    // Container image of zk-devpay-verifier, run with RUN_MODE=job inside the TEE.
    workloadImage: process.env.TEE_WORKLOAD_IMAGE ?? '',
    // Service account attached to the TEE VM. In production, gate the session
    // private key release on Confidential Space attestation via a Workload
    // Identity Pool so ONLY this image hash inside a real TEE can read it.
    vmServiceAccount: process.env.TEE_VM_SERVICE_ACCOUNT ?? '',
    // Use the -debug image family while developing (allows SSH + logs).
    confidentialSpaceImage: optionalEnv(
      'TEE_CONFIDENTIAL_SPACE_IMAGE',
      'projects/confidential-space-images/global/images/family/confidential-space'
    ),
    network: optionalEnv('TEE_NETWORK', 'global/networks/default'),
    // Jobs with no TEE callback within this window are failed by the sweeper
    // and their sessions reverted to 'active' (see jobSweeper.ts).
    jobTimeoutMinutes: optionalNumber('TEE_JOB_TIMEOUT_MINUTES', 15),
  },

  // Optional shared secret for the web BFF -> core path (register/settle).
  // Empty = guard disabled (standalone PoC / local development).
  internalApiKey: process.env.INTERNAL_API_KEY ?? '',

  githubToken: process.env.GITHUB_TOKEN ?? '',
  githubRepo: process.env.GITHUB_REPO ?? '',
  solanaRpcUrl: optionalEnv('SOLANA_RPC_URL', 'https://api.devnet.solana.com'),
  usdcMintDevnet: optionalEnv(
    'USDC_MINT_DEVNET',
    '4zMMC9srt5Ri5X14GAgXhaHii3GnPEPWNFL8DVw6H9'
  ),
  settlementUsdcAmount: optionalNumber('SETTLEMENT_USDC_AMOUNT', 0.01),
  // Secret Manager id for the custodial Solana keypair that pays developers.
  // NOT an employer's personal wallet seed — platform escrow/payout key material.
  employerWalletSecret: optionalEnv('EMPLOYER_WALLET_SECRET', 'employer-wallet-keypair'),
  /**
   * EMPLOYER_API_KEY — PoC service shared secret for POST /api/session/review.
   *
   * NOT employer PII, NOT a per-user password, NOT a Solana key.
   * The web BFF authenticates humans with JWT, then calls core with this header
   * (`x-employer-api-key`). Rename candidate: INTERNAL_REVIEW_KEY.
   */
  employerApiKey: process.env.EMPLOYER_API_KEY ?? '',
  slackBotToken: process.env.SLACK_BOT_TOKEN ?? '',
  slackChannelId: process.env.SLACK_CHANNEL_ID ?? '',
  slackWebhookUrl: process.env.SLACK_WEBHOOK_URL ?? '',
};

export function assertRuntimeConfig(): void {
  if (!config.gcpProjectId && !config.localSecretsDir) {
    console.warn(
      'GCP_PROJECT_ID is not set. Use LOCAL_SECRETS_DIR for local development or configure GCP.'
    );
  }
}

export function assertSettleConfig(): void {
  if (!config.githubToken) {
    throw new Error('GITHUB_TOKEN is required for settlement');
  }

  if (config.verifierMode === 'http') {
    // V1: needs the verifier Cloud Run endpoint.
    if (!config.verifierServiceUrl) {
      throw new Error('VERIFIER_SERVICE_URL is required when VERIFIER_MODE=http');
    }
    return;
  }

  // V2: needs everything to boot a Confidential Space VM and receive callbacks.
  if (!config.gcpProjectId) {
    throw new Error('GCP_PROJECT_ID is required when VERIFIER_MODE=tee');
  }
  if (!config.tee.workloadImage) {
    throw new Error('TEE_WORKLOAD_IMAGE is required when VERIFIER_MODE=tee');
  }
  if (!config.tee.vmServiceAccount) {
    throw new Error('TEE_VM_SERVICE_ACCOUNT is required when VERIFIER_MODE=tee');
  }
  if (!config.serverPublicUrl) {
    throw new Error('SERVER_PUBLIC_URL is required when VERIFIER_MODE=tee');
  }
}

export function assertSolanaConfig(): void {
  if (!config.gcpProjectId && !config.localSecretsDir) {
    throw new Error('Solana settlement requires GCP Secret Manager or LOCAL_SECRETS_DIR');
  }
}

export function assertEmployerAuthConfig(): void {
  // Guards the poorly named EMPLOYER_API_KEY (service secret — see config comment).
  if (!config.employerApiKey) {
    throw new Error('EMPLOYER_API_KEY is required for review endpoint');
  }
}

export function isSlackConfigured(): boolean {
  return Boolean(
    (config.slackBotToken && config.slackChannelId) || config.slackWebhookUrl
  );
}
