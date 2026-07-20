// Solana Pay escrow deposits + payout bookkeeping.
//
// Escrow: the employer transfers USDC to the platform escrow wallet (the same
// custodial wallet the core API pays developers from). We build a Solana Pay
// transfer-request URL with a unique reference key and confirm by finding the
// reference on-chain when the frontend polls.
//
// PAYMENTS_MOCK=true adds a dev-only confirm endpoint so the flow can be
// demonstrated without an on-chain transfer (local demo / CI).
import { Timestamp } from '@google-cloud/firestore';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { encodeURL, findReference, validateTransfer } from '@solana/pay';
import BigNumber from 'bignumber.js';
import { config } from '../config';
import { AppError } from '../middleware/errorHandler';
import { paymentsCol } from './firestore';
import { JobDocument, PaymentDocument } from '../types/web.types';
import { errorFields, logger } from '../utils/logger';
import { escrowTotalUsdc, normalizeJobBudgets } from '../utils/billing';

const connection = new Connection(config.solanaRpcUrl, 'confirmed');

export async function getPayment(paymentId: string): Promise<PaymentDocument> {
  const snap = await paymentsCol.doc(paymentId).get();
  const doc = snap.data() as PaymentDocument | undefined;
  if (!doc) {
    throw new AppError(404, 'Payment not found');
  }
  return doc;
}

export async function createEscrowDeposit(job: JobDocument): Promise<PaymentDocument> {
  if (!config.escrowWalletAddress && !config.paymentsMock) {
    throw new AppError(500, 'ESCROW_WALLET_ADDRESS is not configured');
  }

  const budgets = normalizeJobBudgets(job);
  const amountUsdc = escrowTotalUsdc(budgets);

  const reference = Keypair.generate().publicKey;
  let solanaPayUrl = '';
  if (config.escrowWalletAddress) {
    solanaPayUrl = encodeURL({
      recipient: new PublicKey(config.escrowWalletAddress),
      // @solana/pay depends on a nested bignumber.js; cast past the duplicate type.
      amount: new BigNumber(amountUsdc) as never,
      splToken: new PublicKey(config.usdcMintDevnet),
      reference,
      label: 'zk-DevPay escrow',
      message: `Escrow for job: ${job.title}`,
    }).toString();
  }

  const ref = paymentsCol.doc();
  const now = Timestamp.now();
  const doc: PaymentDocument = {
    paymentId: ref.id,
    jobId: job.jobId,
    employerId: job.employerId,
    type: 'escrow_deposit',
    amountUsdc,
    solanaPayReference: reference.toBase58(),
    solanaPayUrl,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };
  await ref.set(doc);
  logger.info('payment.escrow_created', {
    paymentId: doc.paymentId,
    jobId: job.jobId,
    amountUsdc,
    workBudgetUsdc: budgets.workBudgetUsdc,
    tokenBudgetUsdc: budgets.tokenBudgetUsdc,
  });
  return doc;
}

/**
 * On-chain confirmation check, called when the frontend polls. Returns the
 * updated payment. Throws nothing on "not found yet" — stays pending.
 */
export async function checkEscrowDeposit(payment: PaymentDocument): Promise<PaymentDocument> {
  if (payment.status !== 'pending' || !payment.solanaPayReference) {
    return payment;
  }

  try {
    const reference = new PublicKey(payment.solanaPayReference);
    const sigInfo = await findReference(connection, reference, { finality: 'confirmed' });
    await validateTransfer(
      connection,
      sigInfo.signature,
      {
        recipient: new PublicKey(config.escrowWalletAddress),
        amount: new BigNumber(payment.amountUsdc) as never,
        splToken: new PublicKey(config.usdcMintDevnet),
        reference,
      },
      { commitment: 'confirmed' }
    );
    return await markEscrowConfirmed(payment.paymentId, sigInfo.signature);
  } catch (error) {
    // FindReferenceError = transfer not seen yet; anything else is logged.
    if (error instanceof Error && error.name !== 'FindReferenceError') {
      logger.warn('payment.escrow_check_failed', {
        paymentId: payment.paymentId,
        ...errorFields(error),
      });
    }
    return payment;
  }
}

export async function markEscrowConfirmed(
  paymentId: string,
  signature: string
): Promise<PaymentDocument> {
  await paymentsCol.doc(paymentId).update({
    status: 'confirmed',
    solanaSignature: signature,
    updatedAt: Timestamp.now(),
  });
  logger.info('payment.escrow_confirmed', { paymentId, signature });
  return getPayment(paymentId);
}

/** Records the payout the core pipeline already executed on-chain. */
export async function recordPayout(input: {
  jobId: string;
  employerId: string;
  developerId: string;
  amountUsdc: number;
  solanaSignature: string;
}): Promise<PaymentDocument> {
  const ref = paymentsCol.doc();
  const now = Timestamp.now();
  const doc: PaymentDocument = {
    paymentId: ref.id,
    jobId: input.jobId,
    employerId: input.employerId,
    developerId: input.developerId,
    type: 'payout',
    amountUsdc: input.amountUsdc,
    solanaSignature: input.solanaSignature,
    status: 'confirmed',
    createdAt: now,
    updatedAt: now,
  };
  await ref.set(doc);
  return doc;
}

export async function listPaymentsForUser(userId: string): Promise<PaymentDocument[]> {
  const [asEmployer, asDeveloper] = await Promise.all([
    paymentsCol.where('employerId', '==', userId).get(),
    paymentsCol.where('developerId', '==', userId).get(),
  ]);
  const seen = new Set<string>();
  const all: PaymentDocument[] = [];
  for (const doc of [...asEmployer.docs, ...asDeveloper.docs]) {
    if (!seen.has(doc.id)) {
      seen.add(doc.id);
      all.push(doc.data() as PaymentDocument);
    }
  }
  return all.sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
}
