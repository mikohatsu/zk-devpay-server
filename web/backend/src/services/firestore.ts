import { Firestore } from '@google-cloud/firestore';
import { config } from '../config';

// Same Firestore instance/emulator as the core API; the web platform only
// touches web_-prefixed collections plus web_device_codes.
export const db = new Firestore({
  projectId: config.gcpProjectId || undefined,
  databaseId: config.firestoreDatabaseId,
});

export const usersCol = db.collection('web_users');
export const jobsCol = db.collection('web_jobs');
export const submissionsCol = db.collection('web_submissions');
export const paymentsCol = db.collection('web_payments');
export const deviceCodesCol = db.collection('web_device_codes');
