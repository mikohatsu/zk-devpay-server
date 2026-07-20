// Password hashing with Node's built-in scrypt (no native deps, OWASP-listed
// KDF). Format: scrypt$<N>$<salt hex>$<hash hex>.
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';

const SCRYPT_COST = 16384; // N — interactive-login recommended baseline
const KEY_LEN = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LEN, { N: SCRYPT_COST });
  return `scrypt$${SCRYPT_COST}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, costRaw, saltHex, hashHex] = parts;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, {
    N: Number(costRaw),
  });
  return timingSafeEqual(actual, expected);
}
