import { mkdir, readFile, writeFile } from 'fs/promises';
import path from 'path';
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { config } from '../config';

const secretManagerClient = new SecretManagerServiceClient();

function sessionSecretName(sessionId: string): string {
  return `session-${sessionId}-private-key`;
}

async function storeLocalSecret(secretId: string, value: string): Promise<void> {
  const dir = config.localSecretsDir;
  if (!dir) {
    throw new Error('LOCAL_SECRETS_DIR is not configured');
  }
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${secretId}.pem`), value, 'utf8');
}

async function readLocalSecret(secretId: string): Promise<string> {
  const dir = config.localSecretsDir;
  if (!dir) {
    throw new Error('LOCAL_SECRETS_DIR is not configured');
  }
  return readFile(path.join(dir, `${secretId}.pem`), 'utf8');
}

async function createGcpSecret(secretId: string, value: string): Promise<void> {
  if (!config.gcpProjectId) {
    throw new Error('GCP_PROJECT_ID is required for Secret Manager');
  }

  const parent = `projects/${config.gcpProjectId}`;

  try {
    await secretManagerClient.createSecret({
      parent,
      secretId,
      secret: {
        replication: { automatic: {} },
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('Already exists')) {
      throw error;
    }
  }

  await secretManagerClient.addSecretVersion({
    parent: `${parent}/secrets/${secretId}`,
    payload: { data: Buffer.from(value, 'utf8') },
  });
}

async function readGcpSecret(secretId: string): Promise<string> {
  if (!config.gcpProjectId) {
    throw new Error('GCP_PROJECT_ID is required for Secret Manager');
  }

  const [version] = await secretManagerClient.accessSecretVersion({
    name: `projects/${config.gcpProjectId}/secrets/${secretId}/versions/latest`,
  });

  const payload = version.payload?.data;
  if (!payload) {
    throw new Error(`Secret ${secretId} has no payload`);
  }

  return Buffer.from(payload as Uint8Array).toString('utf8');
}

export async function storeSessionPrivateKey(
  sessionId: string,
  privateKeyPem: string
): Promise<void> {
  const secretId = sessionSecretName(sessionId);
  if (config.localSecretsDir) {
    await storeLocalSecret(secretId, privateKeyPem);
    return;
  }
  await createGcpSecret(secretId, privateKeyPem);
}

export async function getSessionPrivateKey(sessionId: string): Promise<string> {
  const secretId = sessionSecretName(sessionId);
  if (config.localSecretsDir) {
    return readLocalSecret(secretId);
  }
  return readGcpSecret(secretId);
}

export async function getEmployerWalletSecret(): Promise<number[]> {
  const secretId = config.employerWalletSecret;
  const raw = config.localSecretsDir
    ? await readLocalSecret(secretId)
    : await readGcpSecret(secretId);

  const parsed = JSON.parse(raw) as number[];
  if (!Array.isArray(parsed)) {
    throw new Error('Employer wallet secret must be a JSON byte array');
  }
  return parsed;
}

export async function deleteSessionPrivateKey(sessionId: string): Promise<void> {
  // PoC: retain secret versions for audit; production could schedule deletion.
  void sessionId;
}
