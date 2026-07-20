import { FieldValue, Timestamp } from '@google-cloud/firestore';
import { usersCol } from './firestore';
import { hashPassword, verifyPassword } from '../utils/password';
import { AppError } from '../middleware/errorHandler';
import { MeteringMode, UserRole, WebUserDocument } from '../types/web.types';

export interface PublicUser {
  userId: string;
  role: UserRole;
  email: string;
  displayName: string;
  walletAddress?: string;
  slackChannelId?: string;
  meteringMode?: MeteringMode;
  deepMeteringConsentAt?: string;
}

export function toPublicUser(user: WebUserDocument): PublicUser {
  return {
    userId: user.userId,
    role: user.role,
    email: user.email,
    displayName: user.displayName,
    walletAddress: user.walletAddress,
    slackChannelId: user.slackChannelId,
    meteringMode: user.meteringMode ?? 'off',
    deepMeteringConsentAt: user.deepMeteringConsentAt
      ? user.deepMeteringConsentAt.toDate().toISOString()
      : undefined,
  };
}

export async function createUser(input: {
  email: string;
  password: string;
  role: UserRole;
  displayName: string;
  walletAddress?: string;
}): Promise<WebUserDocument> {
  const email = input.email.toLowerCase();
  const existing = await usersCol.where('email', '==', email).limit(1).get();
  if (!existing.empty) {
    throw new AppError(409, 'An account with this email already exists');
  }
  // Wallet is optional at signup; required later when the developer starts work
  // (see job.service startJob).

  const ref = usersCol.doc();
  const now = Timestamp.now();
  const doc: WebUserDocument = {
    userId: ref.id,
    role: input.role,
    email,
    passwordHash: hashPassword(input.password),
    displayName: input.displayName,
    ...(input.walletAddress ? { walletAddress: input.walletAddress } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await ref.set(doc);
  return doc;
}

export async function authenticate(email: string, password: string): Promise<WebUserDocument> {
  const snap = await usersCol.where('email', '==', email.toLowerCase()).limit(1).get();
  const user = snap.empty ? undefined : (snap.docs[0].data() as WebUserDocument);
  // Run the hash check even for unknown emails? Not needed at PoC scale;
  // a uniform error message is enough to avoid account enumeration.
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new AppError(401, 'Invalid email or password');
  }
  return user;
}

export async function getUser(userId: string): Promise<WebUserDocument> {
  const snap = await usersCol.doc(userId).get();
  const user = snap.data() as WebUserDocument | undefined;
  if (!user) {
    throw new AppError(404, 'User not found');
  }
  return user;
}

export async function updateProfile(
  userId: string,
  patch: {
    displayName?: string;
    walletAddress?: string;
    slackChannelId?: string;
    meteringMode?: MeteringMode;
    deepMeteringConsentAt?: Timestamp | null;
  }
): Promise<WebUserDocument> {
  const clean: Record<string, unknown> = {};
  if (patch.displayName !== undefined) clean.displayName = patch.displayName;
  if (patch.walletAddress !== undefined) clean.walletAddress = patch.walletAddress;
  if (patch.slackChannelId !== undefined) clean.slackChannelId = patch.slackChannelId;
  if (patch.meteringMode !== undefined) clean.meteringMode = patch.meteringMode;
  if (patch.deepMeteringConsentAt === null) {
    clean.deepMeteringConsentAt = FieldValue.delete();
  } else if (patch.deepMeteringConsentAt !== undefined) {
    clean.deepMeteringConsentAt = patch.deepMeteringConsentAt;
  }
  if (Object.keys(clean).length > 0) {
    await usersCol.doc(userId).update({ ...clean, updatedAt: Timestamp.now() });
  }
  return getUser(userId);
}
