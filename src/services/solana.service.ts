import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import {
  createAssociatedTokenAccountInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
  getAccount,
} from '@solana/spl-token';
import { config, assertSolanaConfig } from '../config';
import { getEmployerWalletSecret } from './secretManager.service';
import { errorFields, logger, maskWallet } from '../utils/logger';

const USDC_DECIMALS = 6;

/**
 * Pay the developer from the platform custodial wallet.
 *
 * Naming trap: `employerWalletSecret` / EMPLOYER_WALLET_SECRET is the
 * **platform escrow keypair** in Secret Manager — not an employer's personal
 * seed. `amountUsdc` defaults to SETTLEMENT_USDC_AMOUNT when omitted (legacy).
 */
export async function transferUsdcToDeveloper(
  developerWallet: string,
  amountUsdc?: number
): Promise<string> {
  assertSolanaConfig();

  const connection = new Connection(config.solanaRpcUrl, 'confirmed');
  const employerSecret = await getEmployerWalletSecret();
  const employerKeypair = Keypair.fromSecretKey(Uint8Array.from(employerSecret));

  const mint = new PublicKey(config.usdcMintDevnet);
  const developerPubkey = new PublicKey(developerWallet);

  const employerAta = getAssociatedTokenAddressSync(mint, employerKeypair.publicKey);
  const developerAta = getAssociatedTokenAddressSync(mint, developerPubkey);

  const payAmount =
    typeof amountUsdc === 'number' && amountUsdc > 0
      ? amountUsdc
      : config.settlementUsdcAmount;
  const amount = BigInt(Math.round(payAmount * 10 ** USDC_DECIMALS));

  const transaction = new Transaction();

  let createdAta = false;
  try {
    await getAccount(connection, developerAta);
  } catch {
    createdAta = true;
    transaction.add(
      createAssociatedTokenAccountInstruction(
        employerKeypair.publicKey,
        developerAta,
        developerPubkey,
        mint
      )
    );
  }

  transaction.add(
    createTransferInstruction(employerAta, developerAta, employerKeypair.publicKey, amount)
  );

  // Audit log BEFORE money moves so a crash mid-transfer is still traceable.
  logger.info('payout.started', {
    recipient: maskWallet(developerWallet),
    amountUsdc: payAmount,
    createdAta,
  });

  try {
    const signature = await sendAndConfirmTransaction(connection, transaction, [
      employerKeypair,
    ]);

    // The single most important audit record in the pipeline: the on-chain
    // signature is logged immediately after confirmation, independent of any
    // later Firestore write succeeding.
    logger.info('payout.confirmed', {
      recipient: maskWallet(developerWallet),
      amountUsdc: payAmount,
      signature,
    });

    return signature;
  } catch (error) {
    logger.error('payout.failed', {
      recipient: maskWallet(developerWallet),
      amountUsdc: payAmount,
      ...errorFields(error),
    });
    throw error;
  }
}
