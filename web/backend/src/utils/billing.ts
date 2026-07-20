/**
 * Dual billing helpers for marketplace jobs.
 *
 * workBudgetUsdc  — always payable for the deliverable (metering optional).
 * tokenRateUsdcPer1k — USDC charged per 1_000 AI tokens when metering is on.
 * tokenBudgetUsdc — max USDC locked for the token side at escrow time.
 * budgetUsdc      — escrow total (= work + token budgets); legacy single field.
 *
 * None of these are user secrets; they are job commercial terms.
 */
import { JobDocument } from '../types/web.types';

export function escrowTotalUsdc(job: {
  workBudgetUsdc: number;
  tokenBudgetUsdc: number;
}): number {
  return roundUsdc(job.workBudgetUsdc + job.tokenBudgetUsdc);
}

/** Fill missing dual-budget fields for jobs created before the split. */
export function normalizeJobBudgets(job: JobDocument): {
  workBudgetUsdc: number;
  tokenRateUsdcPer1k: number;
  tokenBudgetUsdc: number;
  budgetUsdc: number;
} {
  const work =
    typeof job.workBudgetUsdc === 'number' ? job.workBudgetUsdc : job.budgetUsdc;
  const tokenBudget =
    typeof job.tokenBudgetUsdc === 'number' ? job.tokenBudgetUsdc : 0;
  const rate =
    typeof job.tokenRateUsdcPer1k === 'number' ? job.tokenRateUsdcPer1k : 0;
  return {
    workBudgetUsdc: work,
    tokenRateUsdcPer1k: rate,
    tokenBudgetUsdc: tokenBudget,
    budgetUsdc: escrowTotalUsdc({ workBudgetUsdc: work, tokenBudgetUsdc: tokenBudget }),
  };
}

/**
 * Developer payout bookkeeping amount after verification.
 * Uses live/accumulated tokens; clipped to escrow (work + token budgets).
 */
export function computePayoutUsdc(
  job: JobDocument,
  accumulatedTokens: number
): number {
  const b = normalizeJobBudgets(job);
  if (b.tokenRateUsdcPer1k <= 0 || accumulatedTokens <= 0) {
    return roundUsdc(Math.min(b.workBudgetUsdc, b.budgetUsdc));
  }
  const maxTokensFromBudget =
    b.tokenBudgetUsdc > 0
      ? Math.floor((b.tokenBudgetUsdc / b.tokenRateUsdcPer1k) * 1000)
      : accumulatedTokens;
  const billable = Math.min(accumulatedTokens, maxTokensFromBudget);
  const tokenComponent = (billable / 1000) * b.tokenRateUsdcPer1k;
  return roundUsdc(Math.min(b.workBudgetUsdc + tokenComponent, b.budgetUsdc));
}

function roundUsdc(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}
