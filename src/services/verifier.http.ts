// V1 verifier backend: synchronous HTTP call to the zk-devpay-verifier
// Cloud Run service. The server decrypts prompts in memory (crypto.service)
// and ships plaintext over HTTPS. Selected when VERIFIER_MODE=http.
import { VerificationResult } from '../types/session.types';
import { config } from '../config';

export interface VerifyAlignmentRequest {
  decryptedPrompts: string[];
  diffSnippet: string;
  issueTitle: string;
  accumulatedTokens: number;
  commitCount: number;
}

export async function verifyPromptAlignmentHttp(
  input: VerifyAlignmentRequest
): Promise<VerificationResult> {
  const response = await fetch(`${config.verifierServiceUrl}/api/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Verifier service error (${response.status}): ${body}`);
  }

  const result = (await response.json()) as VerificationResult;

  if (
    typeof result.verificationScore !== 'number' ||
    (result.auditResult !== 'clean' && result.auditResult !== 'anomaly_detected')
  ) {
    throw new Error('Verifier returned invalid verification payload');
  }

  return result;
}
