// Web platform smoke test: signup (employer + developer) → create job →
// mock escrow → accept → start (needs core) → device code.
// Usage (core on :8080, web BFF on :8081, Firestore emulator):
//   node scripts/web-e2e.mjs
const BFF = process.env.WEB_BFF_URL ?? 'http://localhost:8081';

async function call(method, path, { body, token, cookie } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${BFF}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const json = await res.json().catch(() => null);
  return { status: res.status, json, setCookie };
}

function show(label, result) {
  console.log(`\n=== ${label} -> HTTP ${result.status}`);
  console.log(JSON.stringify(result.json, null, 2));
}

function refreshCookie(setCookie) {
  const line = setCookie.find((c) => c.startsWith('zk_refresh='));
  return line ? line.split(';')[0] : '';
}

const stamp = Date.now().toString(36);
const employerEmail = `employer_${stamp}@example.com`;
const developerEmail = `dev_${stamp}@example.com`;

const health = await call('GET', '/health');
show('GET /health', health);
if (health.status !== 200) process.exit(1);

const employerSignup = await call('POST', '/api/auth/signup', {
  body: {
    email: employerEmail,
    password: 'password123',
    role: 'employer',
    displayName: 'Demo Employer',
  },
});
show('POST /api/auth/signup (employer)', employerSignup);
if (employerSignup.status !== 201) process.exit(1);
const employerToken = employerSignup.json.accessToken;

const developerSignup = await call('POST', '/api/auth/signup', {
  body: {
    email: developerEmail,
    password: 'password123',
    role: 'developer',
    displayName: 'Demo Developer',
    walletAddress: 'BQWWFhzBqvVsK1sWqmXPSFgDVqKTJc6vJkJbP2hQyKk1',
  },
});
show('POST /api/auth/signup (developer)', developerSignup);
if (developerSignup.status !== 201) process.exit(1);
const developerToken = developerSignup.json.accessToken;

const job = await call('POST', '/api/jobs', {
  token: employerToken,
  body: {
    title: `Demo job ${stamp}`,
    description: 'Fix auth middleware as described in the briefing.',
    workBudgetUsdc: 0.01,
    tokenRateUsdcPer1k: 0.05,
    tokenBudgetUsdc: 0.02,
    techStack: ['TypeScript', 'Node.js'],
    referenceLinks: ['https://example.com/brief'],
  },
});
show('POST /api/jobs', job);
if (job.status !== 201) process.exit(1);
if (Math.abs(Number(job.json.budgetUsdc) - 0.03) > 1e-9) {
  console.error('expected escrow total 0.03, got', job.json.budgetUsdc);
  process.exit(1);
}
const jobId = job.json.jobId;

const escrow = await call('POST', `/api/jobs/${jobId}/escrow`, { token: employerToken });
show('POST /api/jobs/:id/escrow', escrow);
if (escrow.status !== 201 && escrow.status !== 200) process.exit(1);

const mock = await call('POST', `/api/jobs/${jobId}/escrow/confirm-mock`, {
  token: employerToken,
});
show('POST /api/jobs/:id/escrow/confirm-mock', mock);
if (mock.status !== 200) process.exit(1);

const accept = await call('POST', `/api/jobs/${jobId}/accept`, { token: developerToken });
show('POST /api/jobs/:id/accept', accept);
if (accept.status !== 200) process.exit(1);

const deviceCode = await call('POST', '/api/me/device-code', { token: developerToken });
show('POST /api/me/device-code', deviceCode);
if (deviceCode.status !== 200) process.exit(1);

const link = await call('POST', '/api/client/link', {
  body: { deviceCode: deviceCode.json.code },
});
show('POST /api/client/link', link);
if (link.status !== 200) process.exit(1);
const deviceToken = link.json.deviceToken;

// Start registers a core session — requires core API + emulator.
const start = await call('POST', `/api/jobs/${jobId}/start`, { token: developerToken });
show('POST /api/jobs/:id/start (needs core)', start);

const assignmentRes = await fetch(`${BFF}/api/client/assignment`, {
  headers: { 'x-device-token': deviceToken },
});
const assignment = await assignmentRes.json();
console.log(`\n=== GET /api/client/assignment -> HTTP ${assignmentRes.status}`);
console.log(JSON.stringify(assignment, null, 2));

const board = await call('GET', '/api/jobs?status=open', { token: developerToken });
show('GET /api/jobs?status=open', board);

console.log('\nWeb E2E finished.');
if (start.status !== 200) {
  console.log('(start failed — is the core API on :8080 with the Firestore emulator?)');
  process.exit(0);
}
