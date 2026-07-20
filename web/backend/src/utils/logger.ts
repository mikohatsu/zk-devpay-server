// Minimal structured logger for Cloud Logging (same conventions as the core
// API — see ../../src/utils/logger.ts).
//
// LOGGING RULES (privacy):
//   - NEVER log passwords, tokens, prompt content, or private keys.
//   - Log counts/lengths/ids instead of payloads.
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

export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return { errorName: error.name, errorMessage: error.message };
  }
  return { errorMessage: String(error) };
}

export function maskWallet(wallet: string): string {
  if (wallet.length <= 8) {
    return wallet;
  }
  return `${wallet.slice(0, 4)}...${wallet.slice(-4)}`;
}
