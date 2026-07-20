// Access JWTs + rotating refresh tokens + device tokens for the local client.
//
// Refresh/device tokens are `<authSessionId>.<secret>`; only the SHA-256 hash
// of the secret is persisted (same pattern as the core API's TEE job tokens).
import { createHash, randomBytes, randomInt } from 'crypto';
import { FieldValue, Timestamp } from '@google-cloud/firestore';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { usersCol, deviceCodesCol } from './firestore';
import { AccessTokenPayload, AuthSessionDocument, UserRole } from '../types/web.types';
import { AppError } from '../middleware/errorHandler';

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function authSessions(userId: string) {
  return usersCol.doc(userId).collection('auth_sessions');
}

// ---------------------------------------------------------------------------
// Access tokens (JWT, 15 min)
// ---------------------------------------------------------------------------

export function signAccessToken(userId: string, role: UserRole): string {
  const payload: AccessTokenPayload = { sub: userId, role };
  return jwt.sign(payload, config.jwtSecret, {
    expiresIn: config.accessTokenTtlSeconds,
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    return jwt.verify(token, config.jwtSecret) as AccessTokenPayload;
  } catch {
    throw new AppError(401, 'Invalid or expired access token');
  }
}

// ---------------------------------------------------------------------------
// Refresh / device tokens (opaque, hashed at rest)
// ---------------------------------------------------------------------------

async function issueOpaqueToken(
  userId: string,
  kind: 'refresh' | 'device',
  ttlMs: number
): Promise<string> {
  const ref = authSessions(userId).doc();
  const secret = randomBytes(32).toString('hex');
  const doc: AuthSessionDocument = {
    authSessionId: ref.id,
    userId,
    kind,
    tokenHash: hashSecret(secret),
    expiresAt: Timestamp.fromMillis(Date.now() + ttlMs),
    revoked: false,
    createdAt: Timestamp.now(),
  };
  await ref.set(doc);
  return `${userId}.${ref.id}.${secret}`;
}

async function resolveOpaqueToken(
  token: string,
  kind: 'refresh' | 'device'
): Promise<AuthSessionDocument> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new AppError(401, `Malformed ${kind} token`);
  }
  const [userId, authSessionId, secret] = parts;
  const snap = await authSessions(userId).doc(authSessionId).get();
  const doc = snap.data() as AuthSessionDocument | undefined;
  if (
    !doc ||
    doc.kind !== kind ||
    doc.revoked ||
    doc.tokenHash !== hashSecret(secret) ||
    doc.expiresAt.toMillis() < Date.now()
  ) {
    throw new AppError(401, `Invalid or expired ${kind} token`);
  }
  return doc;
}

export async function issueRefreshToken(userId: string): Promise<string> {
  return issueOpaqueToken(userId, 'refresh', config.refreshTokenTtlDays * 86_400_000);
}

/** Rotation: validates, revokes the old session, issues a fresh token. */
export async function rotateRefreshToken(
  token: string
): Promise<{ userId: string; newToken: string }> {
  const doc = await resolveOpaqueToken(token, 'refresh');
  await authSessions(doc.userId).doc(doc.authSessionId).update({ revoked: true });
  const newToken = await issueRefreshToken(doc.userId);
  return { userId: doc.userId, newToken };
}

export async function revokeRefreshToken(token: string): Promise<void> {
  try {
    const doc = await resolveOpaqueToken(token, 'refresh');
    await authSessions(doc.userId).doc(doc.authSessionId).update({ revoked: true });
  } catch {
    // Logout with an already-invalid token is fine.
  }
}

// ---------------------------------------------------------------------------
// Device linking (local zk-devpay-client)
// ---------------------------------------------------------------------------

const DEVICE_CODE_TTL_MS = 5 * 60_000;
const DEVICE_TOKEN_TTL_MS = 90 * 86_400_000;

export async function createDeviceCode(userId: string): Promise<{ code: string; expiresInSeconds: number }> {
  const code = String(randomInt(100000, 1000000));
  await deviceCodesCol.doc(code).set({
    code,
    userId,
    used: false,
    expiresAt: Timestamp.fromMillis(Date.now() + DEVICE_CODE_TTL_MS),
    createdAt: FieldValue.serverTimestamp(),
  });
  return { code, expiresInSeconds: DEVICE_CODE_TTL_MS / 1000 };
}

export async function exchangeDeviceCode(code: string): Promise<string> {
  const ref = deviceCodesCol.doc(code);
  const snap = await ref.get();
  const doc = snap.data();
  if (!doc || doc.used || doc.expiresAt.toMillis() < Date.now()) {
    throw new AppError(401, 'Invalid or expired device code');
  }
  await ref.update({ used: true });
  return issueOpaqueToken(doc.userId, 'device', DEVICE_TOKEN_TTL_MS);
}

export async function resolveDeviceToken(token: string): Promise<string> {
  const doc = await resolveOpaqueToken(token, 'device');
  return doc.userId;
}

/** Revoke the exact device session presented by the local client (Unlink). */
export async function revokeDeviceToken(token: string): Promise<void> {
  try {
    const doc = await resolveOpaqueToken(token, 'device');
    await authSessions(doc.userId).doc(doc.authSessionId).update({ revoked: true });
  } catch {
    // Already invalid / already revoked — treat as success for Unlink UX.
  }
}

export async function listDeviceSessions(
  userId: string
): Promise<{ authSessionId: string; createdAt: string; expiresAt: string }[]> {
  const snap = await authSessions(userId).where('kind', '==', 'device').get();
  return snap.docs
    .map((d) => d.data() as AuthSessionDocument)
    .filter((d) => !d.revoked && d.expiresAt.toMillis() > Date.now())
    .sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis())
    .map((d) => ({
      authSessionId: d.authSessionId,
      createdAt: d.createdAt.toDate().toISOString(),
      expiresAt: d.expiresAt.toDate().toISOString(),
    }));
}

export async function revokeDeviceSession(userId: string, authSessionId: string): Promise<void> {
  const ref = authSessions(userId).doc(authSessionId);
  const snap = await ref.get();
  const doc = snap.data() as AuthSessionDocument | undefined;
  if (!doc || doc.kind !== 'device') {
    throw new AppError(404, 'Device session not found');
  }
  await ref.update({ revoked: true });
}

export async function revokeAllDeviceSessions(userId: string): Promise<number> {
  const snap = await authSessions(userId).where('kind', '==', 'device').get();
  let n = 0;
  for (const d of snap.docs) {
    const doc = d.data() as AuthSessionDocument;
    if (!doc.revoked) {
      await d.ref.update({ revoked: true });
      n += 1;
    }
  }
  return n;
}

/** Poll helper for the web UI after issuing a device code. */
export async function getDeviceCodeStatus(
  code: string,
  userId: string
): Promise<{ used: boolean; expired: boolean }> {
  const snap = await deviceCodesCol.doc(code).get();
  const doc = snap.data();
  if (!doc || doc.userId !== userId) {
    throw new AppError(404, 'Device code not found');
  }
  return {
    used: Boolean(doc.used),
    expired: doc.expiresAt.toMillis() < Date.now(),
  };
}
