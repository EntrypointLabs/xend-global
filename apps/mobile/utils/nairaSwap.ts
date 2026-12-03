import { CARDS_ORIGIN, CARDS_PATH } from "@/utils/countryCards";
import type { SwapToken } from "@/utils/swap";

/**
 * Naira as Swap shows it. It has no mint: choosing it on one side turns the
 * swap into a bank deposit or a bank payout instead of a trade on chain.
 */
export const NAIRA_TOKEN: SwapToken = {
  mint: "NGN",
  symbol: "NGN",
  name: "Nigerian naira",
  decimals: 2,
  iconUrl: `${CARDS_ORIGIN}${CARDS_PATH}flags/ng.png`,
};

export function isNaira(token: Pick<SwapToken, "mint">): boolean {
  return token.mint === NAIRA_TOKEN.mint;
}

/** The smallest naira amount the deposit partner takes. */
export const MIN_NAIRA = 100;

/** The smallest bank payout the payout partner takes. */
export const MIN_PAYOUT_NAIRA = 1_000;

export type NairaSwapMode = "buy" | "sell";

export function nairaSwapMode(pair: {
  pay: SwapToken;
  receive: SwapToken;
}): NairaSwapMode | null {
  if (isNaira(pair.pay)) return "buy";
  if (isNaira(pair.receive)) return "sell";
  return null;
}

/**
 * USDC, in its smallest units, worth `naira` whole naira at `ngnPerUsd`.
 * Rounded down, so the amount drawn never exceeds what was asked for.
 */
export function usdcForNaira(naira: number, ngnPerUsd: number): string {
  if (!(naira > 0) || !(ngnPerUsd > 0)) return "0";
  return String(Math.floor((naira / ngnPerUsd) * 1_000_000));
}

/** Whole naira worth `usdcRaw` USDC at `ngnPerUsd`, rounded down. */
export function nairaForUsdc(usdcRaw: string, ngnPerUsd: number): number {
  const usdc = Number(usdcRaw) / 1_000_000;
  if (!(usdc > 0) || !(ngnPerUsd > 0)) return 0;
  return Math.floor(usdc * ngnPerUsd);
}

/**
 * The payout order to open so its deposit fits inside `available` USDC.
 * The partner adds its fee on top of what is sent, so a first order for all
 * of it can ask for more than there is; the second asks for that much less.
 */
export function payoutRetryAmount(
  available: bigint,
  firstDeposit: bigint
): bigint | null {
  const over = firstDeposit - available;
  if (over <= 0n) return null;
  const retry = available - over;
  return retry > 0n ? retry : null;
}
