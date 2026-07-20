import { Firestore, FieldValue, Timestamp } from '@google-cloud/firestore';
import { config } from '../config';
import {
  EncryptedLogDocument,
  SessionDocument,
  SessionStatus,
  TokenCount,
} from '../types/session.types';

const firestore = new Firestore({
  projectId: config.gcpProjectId || undefined,
  databaseId: config.firestoreDatabaseId,
});

const sessions = firestore.collection('sessions');

function sessionRef(sessionId: string) {
  return sessions.doc(sessionId);
}

function logsRef(sessionId: string) {
  return sessionRef(sessionId).collection('logs');
}

export async function createSession(input: {
  sessionId: string;
  developerWallet: string;
  projectId: string;
  issueId: number;
  rsaPublicKeyPem: string;
  workBudgetUsdc?: number;
  tokenRateUsdcPer1k?: number;
  tokenBudgetUsdc?: number;
  allowEmptyLogs?: boolean;
}): Promise<SessionDocument> {
  const now = Timestamp.now();
  const doc: SessionDocument = {
    sessionId: input.sessionId,
    developerWallet: input.developerWallet,
    projectId: input.projectId,
    issueId: input.issueId,
    rsaPublicKeyPem: input.rsaPublicKeyPem,
    status: 'active',
    accumulatedTokens: 0,
    ...(typeof input.workBudgetUsdc === 'number'
      ? { workBudgetUsdc: input.workBudgetUsdc }
      : {}),
    ...(typeof input.tokenRateUsdcPer1k === 'number'
      ? { tokenRateUsdcPer1k: input.tokenRateUsdcPer1k }
      : {}),
    ...(typeof input.tokenBudgetUsdc === 'number'
      ? { tokenBudgetUsdc: input.tokenBudgetUsdc }
      : {}),
    ...(input.allowEmptyLogs ? { allowEmptyLogs: true } : {}),
    createdAt: now,
    updatedAt: now,
  };

  await sessionRef(input.sessionId).set(doc);
  return doc;
}

export async function getSession(sessionId: string): Promise<SessionDocument | null> {
  const snap = await sessionRef(sessionId).get();
  if (!snap.exists) {
    return null;
  }
  return snap.data() as SessionDocument;
}

export async function appendEncryptedLog(
  sessionId: string,
  encryptedPrompt: string,
  tokenCount: TokenCount,
  timestamp: string
): Promise<number> {
  const ref = sessionRef(sessionId);

  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      throw new Error('Session not found');
    }

    const session = snap.data() as SessionDocument;
    if (session.status !== 'active') {
      throw new Error(`Session is not active: ${session.status}`);
    }

    const accumulatedTokens = session.accumulatedTokens + tokenCount.totalTokens;
    const logRef = logsRef(sessionId).doc();

    const logDoc: EncryptedLogDocument = {
      encryptedPrompt,
      tokenCount,
      timestamp,
      createdAt: Timestamp.now(),
    };

    tx.set(logRef, logDoc);
    tx.update(ref, {
      accumulatedTokens,
      updatedAt: Timestamp.now(),
    });

    return accumulatedTokens;
  });
}

export async function listEncryptedLogs(sessionId: string): Promise<EncryptedLogDocument[]> {
  const snap = await logsRef(sessionId).orderBy('createdAt', 'asc').get();
  return snap.docs.map((doc) => doc.data() as EncryptedLogDocument);
}

/**
 * Hard-delete ciphertext after verification (privacy guarantee).
 * Called from finalizeVerification before payout or Slack escalate.
 * Employers never receive these blobs via public APIs.
 */
export async function purgeEncryptedLogs(sessionId: string): Promise<void> {
  const snap = await logsRef(sessionId).get();
  if (snap.empty) {
    return;
  }

  const batch = firestore.batch();
  snap.docs.forEach((doc) => batch.delete(doc.ref));
  await batch.commit();
}

/** Mark that ciphertext + private key are gone (employer-blind audit). */
export async function markPromptsPurged(sessionId: string): Promise<void> {
  await sessionRef(sessionId).update({
    promptsPurgedAt: Timestamp.now(),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

export async function updateSessionStatus(
  sessionId: string,
  status: SessionStatus,
  fields: Partial<SessionDocument> = {}
): Promise<void> {
  await sessionRef(sessionId).update({
    status,
    updatedAt: FieldValue.serverTimestamp(),
    ...fields,
  });
}

export async function markSessionProcessing(sessionId: string): Promise<boolean> {
  const ref = sessionRef(sessionId);

  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      throw new Error('Session not found');
    }

    const session = snap.data() as SessionDocument;
    if (session.status === 'settled' || session.status === 'pending_manual_review') {
      return false;
    }
    if (session.status === 'processing') {
      return false;
    }
    if (session.status !== 'active') {
      throw new Error(`Session cannot be settled from status: ${session.status}`);
    }

    tx.update(ref, {
      status: 'processing',
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
}
