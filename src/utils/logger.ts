// Minimal structured logger for Cloud Logging.
//
// Emits one JSON object per line to stdout/stderr. Cloud Logging parses the
// `severity` and `message` fields automatically, so pipeline stages can be
// monitored with log-based queries/alerts, e.g.:
//   jsonPayload.event="settle.verified" AND jsonPayload.verificationScore<80
//
// LOGGING RULES (privacy):
//   - NEVER log prompt plaintext, decrypted content, private keys, or tokens.
//   - Log counts/lengths/scores instead of payloads.
//   - Wallet addresses must be masked with maskWallet().
type Severity = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';

export type LogFields = Record<string, unknown>;

function emit(severity: Severity, event: string, fields: LogFields): void {
  const line = JSON.stringify({
    severity,
    message: event,
    event,
    ...fields,
    time: new Date().toISOString(),
  });
  if (severity === 'ERROR' || severity === 'CRITICAL') {
    console.error(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (event: string, fields: LogFields = {}) => emit('DEBUG', event, fields),
  info: (event: string, fields: LogFields = {}) => emit('INFO', event, fields),
  warn: (event: string, fields: LogFields = {}) => emit('WARNING', event, fields),
  error: (event: string, fields: LogFields = {}) => emit('ERROR', event, fields),
  critical: (event: string, fields: LogFields = {}) => emit('CRITICAL', event, fields),
};

/** Serialize an unknown error into safe log fields (message + name only). */
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return { errorName: error.name, errorMessage: error.message };
  }
  return { errorMessage: String(error) };
}

/** Mask a wallet address for logs/notifications: keep first/last 4 chars. */
export function maskWallet(wallet: string): string {
  if (wallet.length <= 8) {
    return wallet;
  }
  return `${wallet.slice(0, 4)}...${wallet.slice(-4)}`;
}

/** Truncate free-form text (e.g. upstream error reasons) before persisting/logging. */
export function truncateReason(reason: string, maxChars = 500): string {
  if (reason.length <= maxChars) {
    return reason;
  }
  return `${reason.slice(0, maxChars)}... [truncated]`;
}
