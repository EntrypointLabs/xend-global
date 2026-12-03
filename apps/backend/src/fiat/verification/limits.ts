import type { FiatDirection, FiatStatus } from '../fiat-provider.interface';
import type { FiatOrder, FiatQuote } from '../fiat.types';

export const DEFAULT_UNVERIFIED_LIMIT_NAIRA = 50_000;
/** PAJ's cap once a Consumer has passed BVN verification. */
export const DEFAULT_VERIFIED_LIMIT_NAIRA = 5_000_000;
export const LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;

// An order that ended without money moving no longer uses the allowance. An
// expired deposit that is paid late moves back to processing and counts again.
const RELEASED: ReadonlySet<FiatStatus> = new Set([
  'failed',
  'expired',
  'returned',
]);

/** The naira side of a quote: what is sent in, or what the bank receives. */
export function nairaMinorOf(quote: Pick<FiatQuote, 'debit' | 'credit'>) {
  if (quote.debit.currency === 'NGN') return BigInt(quote.debit.amountMinor);
  if (quote.credit.currency === 'NGN') return BigInt(quote.credit.amountMinor);
  return 0n;
}

/**
 * Adding and sending each have their own allowance, so naira added today does
 * not use up what can be sent today.
 */
export function usedNairaMinor(
  orders: FiatOrder[],
  since: number,
  direction: FiatDirection,
): bigint {
  return orders
    .filter(
      (order) =>
        !order.simulation &&
        order.route.direction === direction &&
        !RELEASED.has(order.status) &&
        Date.parse(order.createdAt) >= since,
    )
    .reduce((sum, order) => sum + nairaMinorOf(order.quote), 0n);
}

export interface LimitCheck {
  /** The cap that applies to this Consumer now: unverified or verified. */
  limitMinor: string;
  usedMinor: string;
  /** True when this amount needs a verified identity. */
  verificationRequired: boolean;
  /** True when the amount is past even the verified cap, so verifying won't help. */
  limitReached: boolean;
}

/**
 * Both caps count the same way: per order and across any 24 hours in one
 * direction, so a large amount cannot be split to avoid them.
 */
export function checkNairaLimit(input: {
  amountMinor: bigint;
  usedMinor: bigint;
  unverifiedLimitMinor: bigint;
  verifiedLimitMinor: bigint;
  verified: boolean;
}): LimitCheck {
  const over = (limit: bigint) =>
    input.amountMinor > limit || input.usedMinor + input.amountMinor > limit;
  const limitReached = over(input.verifiedLimitMinor);
  return {
    limitMinor: (input.verified
      ? input.verifiedLimitMinor
      : input.unverifiedLimitMinor
    ).toString(),
    usedMinor: input.usedMinor.toString(),
    verificationRequired:
      !input.verified && !limitReached && over(input.unverifiedLimitMinor),
    limitReached,
  };
}
