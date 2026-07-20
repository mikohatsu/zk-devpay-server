// Local E2E smoke test against a dev server + Firestore emulator.
// Usage: node scripts/local-e2e.mjs
// Covers: health -> register -> client-side encryption -> log x2 ->
// status polling -> settle (expected to fail locally without GITHUB_TOKEN).
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { encryptPayload } = require('../dist/services/crypto.service.js');

const BASE = process.env.SERVER_URL ?? 'http://localhost:8080';

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function show(label, result) {
  console.log(`\n=== ${label} -> HTTP ${result.status}`);
  console.log(JSON.stringify(result.json, null, 2));
}

const health = await call('GET', '/health');
show('GET /health', health);
if (health.status !== 200) process.exit(1);

const register = await call('POST', '/api/session/register', {
  developerWallet: 'BQWWFhzBqvVsK1sWqmXPSFgDVqKTJc6vJkJbP2hQyKk1',
  projectId: 'zk-devpay/demo-repo',
  issueId: 104,
});
show('POST /api/session/register', register);
if (register.status !== 201) process.exit(1);

const { sessionId, rsaPublicKey } = register.json;

// Simulate the desktop client: encrypt prompts with the vended public key.
const prompts = [
  'Refactor the auth middleware to support JWT rotation as described in issue #104.',
  'Write unit tests for the new token refresh flow and fix the race condition.',
];

for (const [i, prompt] of prompts.entries()) {
  const logResult = await call('POST', '/api/session/log', {
    sessionId,
    encryptedPrompt: encryptPayload(rsaPublicKey, prompt),
    tokenCount: { promptTokens: 120 + i, completionTokens: 300 + i, totalTokens: 420 + 2 * i },
    timestamp: new Date().toISOString(),
  });
  show(`POST /api/session/log #${i + 1}`, logResult);
  if (logResult.status !== 200) process.exit(1);
}

show(`GET /api/session/${sessionId}`, await call('GET', `/api/session/${sessionId}`));

// Negative-path checks: validation error must be 400 (not 500).
show(
  'POST /api/session/log (invalid payload)',
  await call('POST', '/api/session/log', { sessionId, encryptedPrompt: '' })
);

// Settle is expected to fail locally (no GITHUB_TOKEN); the session must
// remain retryable afterwards.
show('POST /api/session/settle', await call('POST', '/api/session/settle', { sessionId }));
show(`GET /api/session/${sessionId} (after settle attempt)`, await call('GET', `/api/session/${sessionId}`));

console.log('\nLocal E2E finished.');
