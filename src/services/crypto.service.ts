/**
 * Hybrid E2EE for prompt logs (client ↔ core).
 *
 * Wire format (base64): RSA-OAEP(aesKey) || iv(12) || authTag(16) || ciphertext
 * Must stay in sync with zk-devpay-client encrypt_payload() and verifier crypto.
 * Private key lives in Secret Manager / TEE only; purged after verification.
 */
import { createCipheriv, createDecipheriv, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, constants } from 'crypto';

const RSA_OPTIONS = {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki' as const, format: 'pem' as const },
  privateKeyEncoding: { type: 'pkcs8' as const, format: 'pem' as const },
};

// RSA-OAEP max plaintext for 2048-bit key with SHA-256
const MAX_PLAINTEXT_BYTES = 190;

export interface RsaKeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
}

export function generateRsaKeyPair(): RsaKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', RSA_OPTIONS);
  return {
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
  };
}

function encryptChunk(publicKeyPem: string, chunk: Buffer): Buffer {
  return publicEncrypt(
    {
      key: publicKeyPem,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    chunk
  );
}

function decryptChunk(privateKeyPem: string, chunk: Buffer): Buffer {
  return privateDecrypt(
    {
      key: privateKeyPem,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    chunk
  );
}

/** Hybrid encrypt for payloads larger than RSA block size (client-side compatible). */
export function encryptPayload(publicKeyPem: string, plaintext: string): string {
  const aesKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const encryptedAesKey = encryptChunk(publicKeyPem, aesKey);

  return Buffer.concat([encryptedAesKey, iv, authTag, encrypted]).toString('base64');
}

export function decryptPayload(privateKeyPem: string, encryptedBase64: string): string {
  const payload = Buffer.from(encryptedBase64, 'base64');

  // Hybrid format: RSA(256) + IV(12) + tag(16) + ciphertext
  if (payload.length > 256 + 12 + 16) {
    const encryptedAesKey = payload.subarray(0, 256);
    const iv = payload.subarray(256, 268);
    const authTag = payload.subarray(268, 284);
    const ciphertext = payload.subarray(284);
    const aesKey = decryptChunk(privateKeyPem, encryptedAesKey);
    const decipher = createDecipheriv('aes-256-gcm', aesKey, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  // Legacy/single-chunk RSA-OAEP
  if (payload.length <= MAX_PLAINTEXT_BYTES + 256) {
    return decryptChunk(privateKeyPem, payload).toString('utf8');
  }

  throw new Error('Unsupported encrypted payload format');
}

export function decryptPromptLogs(privateKeyPem: string, encryptedPrompts: string[]): string[] {
  return encryptedPrompts.map((encrypted) => decryptPayload(privateKeyPem, encrypted));
}
