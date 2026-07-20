// HTTP client for the core verification/settlement API (Module 2).
// The core API is internal-only in deployed environments; requests carry
// x-internal-api-key when INTERNAL_API_KEY is configured.
import { config } from '../config';
import { AppError } from '../middleware/errorHandler';

interface CoreRequestOptions {
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
}

async function coreRequest<T>(options: CoreRequestOptions): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(config.internalApiKey ? { 'x-internal-api-key': config.internalApiKey } : {}),
    ...options.headers,
  };

  let res: Response;
  try {
    res = await fetch(`${config.coreApiUrl}${options.path}`, {
      method: options.method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    throw new AppError(502, 'Core API is unreachable', {
      cause: error instanceof Error ? error.message : String(error),
    });
  }

  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const message =
      (json?.error as string | undefined) ?? `Core API responded with ${res.status}`;
    throw new AppError(502, `Core API error: ${message}`, { coreStatus: res.status });
  }
  return json as T;
}

export interface CoreRegisterResponse {
  sessionId: string;
  rsaPublicKey: string;
  status: string;
}

export function coreRegisterSession(input: {
  developerWallet: string;
  projectId: string;
  issueId: number;
  workBudgetUsdc?: number;
  tokenRateUsdcPer1k?: number;
  tokenBudgetUsdc?: number;
  allowEmptyLogs?: boolean;
}): Promise<CoreRegisterResponse> {
  return coreRequest({ method: 'POST', path: '/api/session/register', body: input });
}

export interface CoreSettleResponse {
  sessionId: string;
  status: 'settled' | 'pending_manual_review' | 'processing';
  verificationScore?: number;
  auditResult?: 'clean' | 'anomaly_detected';
  transactionHash?: string;
  reason?: string;
  jobId?: string;
}

export function coreSettleSession(sessionId: string): Promise<CoreSettleResponse> {
  return coreRequest({ method: 'POST', path: '/api/session/settle', body: { sessionId } });
}

export interface CoreSessionStatus {
  sessionId: string;
  status: 'active' | 'processing' | 'settled' | 'pending_manual_review' | 'rejected';
  accumulatedTokens: number;
  verificationScore?: number;
  auditResult?: 'clean' | 'anomaly_detected';
  transactionHash?: string;
  reason?: string;
}

export function coreGetSession(sessionId: string): Promise<CoreSessionStatus> {
  return coreRequest({ method: 'GET', path: `/api/session/${sessionId}` });
}

export interface CoreReviewResponse {
  sessionId: string;
  status: 'settled' | 'rejected';
  transactionHash?: string;
}

/**
 * Manual approve/reject after AI escalate. Attaches EMPLOYER_API_KEY as
 * `x-employer-api-key` — a BFF→core service secret, not a human password.
 */
export function coreReviewSession(
  sessionId: string,
  action: 'approve' | 'reject'
): Promise<CoreReviewResponse> {
  return coreRequest({
    method: 'POST',
    path: '/api/session/review',
    body: { sessionId, action },
    headers: config.coreEmployerApiKey
      ? { 'x-employer-api-key': config.coreEmployerApiKey }
      : {},
  });
}
