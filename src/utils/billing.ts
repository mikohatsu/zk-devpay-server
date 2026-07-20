/**
 * Dual billing helper for on-chain payout amount.
 *
 * - workBudgetUsdc: deliverable pay (even if metering is off / zero logs)
 * - tokenRateUsdcPer1k: USDC per 1000 tokens when metering recorded usage
 * - tokenBudgetUsdc: max USDC reserved for the token side of escrow
 * - fallbackUsdc: legacy SETTLEMENT_USDC_AMOUNT when session has no budgets
 *
 * Final payout is clipped to work + tokenBudget (escrow lock).
 */
export function computeSessionPayoutUsdc(session: {
  workBudgetUsdc?: number;
  tokenRateUsdcPer1k?: number;
  tokenBudgetUsdc?: number;
  accumulatedTokens: number;
  fallbackUsdc: number;
}): number {
  const work = session.workBudgetUsdc;
  if (typeof work !== 'number' || !(work >= 0)) {
    return session.fallbackUsdc;
  }
  const rate = session.tokenRateUsdcPer1k ?? 0;
  const tokenBudget = session.tokenBudgetUsdc ?? 0;
  const escrow = work + tokenBudget;
  if (rate <= 0 || session.accumulatedTokens <= 0) {
    return roundUsdc(Math.min(work, escrow));
  }
  const maxTokens =
    tokenBudget > 0
      ? Math.floor((tokenBudget / rate) * 1000)
      : session.accumulatedTokens;
  const billable = Math.min(session.accumulatedTokens, maxTokens);
  const tokenComponent = (billable / 1000) * rate;
  return roundUsdc(Math.min(work + tokenComponent, escrow));
}

function roundUsdc(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}
