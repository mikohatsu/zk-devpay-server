import { describe, expect, it } from 'vitest';
import {
  decryptPayload,
  decryptPromptLogs,
  encryptPayload,
  generateRsaKeyPair,
} from '../services/crypto.service';

describe('crypto.service', () => {
  it('round-trips a prompt through hybrid RSA-OAEP + AES-256-GCM', () => {
    const { publicKeyPem, privateKeyPem } = generateRsaKeyPair();
    const plaintext = 'Refactor the auth middleware to support JWT rotation. '.repeat(50);

    const encrypted = encryptPayload(publicKeyPem, plaintext);
    expect(encrypted).not.toContain(plaintext.slice(0, 20));

    const decrypted = decryptPayload(privateKeyPem, encrypted);
    expect(decrypted).toBe(plaintext);
  });

  it('decrypts a batch of encrypted prompts in order', () => {
    const { publicKeyPem, privateKeyPem } = generateRsaKeyPair();
    const prompts = ['first prompt', 'second prompt', 'third prompt'];

    const encrypted = prompts.map((p) => encryptPayload(publicKeyPem, p));
    expect(decryptPromptLogs(privateKeyPem, encrypted)).toEqual(prompts);
  });

  it('rejects tampered ciphertext (GCM auth tag)', () => {
    const { publicKeyPem, privateKeyPem } = generateRsaKeyPair();
    const encrypted = Buffer.from(encryptPayload(publicKeyPem, 'sensitive prompt'), 'base64');
    encrypted[encrypted.length - 1] ^= 0xff;

    expect(() => decryptPayload(privateKeyPem, encrypted.toString('base64'))).toThrow();
  });
});
