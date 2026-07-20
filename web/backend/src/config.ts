// Web BFF configuration. Loads .env for local development.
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

export const config = {
  port: optionalNumber('WEB_PORT', 8081),
  nodeEnv: optionalEnv('NODE_ENV', 'development'),

  // Firestore (same instance/emulator as the core API; web_ collections only).
  gcpProjectId: optionalEnv('GCP_PROJECT_ID', ''),
  firestoreDatabaseId: optionalEnv('FIRESTORE_DATABASE_ID', '(default)'),

  // Core API (Module 2). Never exposed to browsers; the BFF proxies it.
  coreApiUrl: optionalEnv('CORE_API_URL', 'http://localhost:8080'),
  /**
   * INTERNAL_API_KEY — shared secret BFF → core (header x-internal-api-key).
   * Not user PII. Empty disables the guard on both sides (local PoC).
   */
  internalApiKey: process.env.INTERNAL_API_KEY ?? '',
  /**
   * EMPLOYER_API_KEY (config field: coreEmployerApiKey) — service secret for
   * core POST /api/session/review. NOT an employer's personal API key.
   * Humans use JWT on the BFF; BFF attaches this header when proxying review.
   */
  coreEmployerApiKey: process.env.EMPLOYER_API_KEY ?? '',

  // Auth (human users — passwords hashed in Firestore; these are signing secrets)
  jwtSecret: optionalEnv('JWT_SECRET', 'dev-only-secret-change-me'),
  accessTokenTtlSeconds: optionalNumber('ACCESS_TOKEN_TTL_SECONDS', 15 * 60),
  refreshTokenTtlDays: optionalNumber('REFRESH_TOKEN_TTL_DAYS', 7),

  // Volatile token-usage sync. Unset REDIS_URL = in-memory fallback (single
  // instance only; fine for local dev). Production: GCP Memorystore.
  redisUrl: process.env.REDIS_URL ?? '',

  // Submission attachments. Local disk for PoC; swap for GCS in production.
  uploadsDir: optionalEnv('UPLOADS_DIR', './web-uploads'),
  maxUploadBytes: optionalNumber('MAX_UPLOAD_BYTES', 10 * 1024 * 1024),

  // Solana Pay escrow
  solanaRpcUrl: optionalEnv('SOLANA_RPC_URL', 'https://api.devnet.solana.com'),
  usdcMintDevnet: optionalEnv(
    'USDC_MINT_DEVNET',
    '4zMMC9srt5Ri5X14GAgXhaHii3GnPEPWNFL8DVw6H9'
  ),
  // Platform escrow wallet PUBLIC address (the custodial keypair itself stays
  // in Secret Manager on the core side, which pays out from it).
  escrowWalletAddress: process.env.ESCROW_WALLET_ADDRESS ?? '',
  // PoC/demo switch: allows confirming escrow without an on-chain transfer.
  paymentsMock: optionalEnv('PAYMENTS_MOCK', 'false') === 'true',

  // Static frontend build (production single-container serving).
  frontendDist: process.env.FRONTEND_DIST ?? '',
};

export function assertRuntimeConfig(): void {
  if (config.nodeEnv === 'production' && config.jwtSecret === 'dev-only-secret-change-me') {
    throw new Error('JWT_SECRET must be set in production');
  }
}
