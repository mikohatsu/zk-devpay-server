// Dual billing: work budget always; token component only when rate > 0 and tokens > 0.
import { JobDocument } from '../types/web.types';

export function escrowTotalUsdc(job: {
  workBudgetUsdc: number;
  tokenBudgetUsdc: number;
}): number {
  return roundUsdc(job.workBudgetUsdc + job.tokenBudgetUsdc);
}

/** Normalize legacy jobs that only have budgetUsdc. */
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
