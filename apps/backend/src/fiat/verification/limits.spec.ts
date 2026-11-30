import type { FiatOrder } from '../fiat.types';
import { checkNairaLimit, nairaMinorOf, usedNairaMinor } from './limits';
import { providerFiatStatus } from '../fiat-state';

const LIMIT = 5_000_000n; // ₦50,000 in kobo

function order(
  naira: number,
  status: FiatOrder['status'],
  createdAt = new Date().toISOString(),
  simulation = false,
  direction: 'receive' | 'send' = 'receive',
): FiatOrder {
  return {
    status,
    createdAt,
    simulation,
    route: { direction },
    quote: {
      debit: { currency: 'NGN', amountMinor: String(naira * 100), decimals: 2 },
      credit: { currency: 'USDC', amountMinor: '1', decimals: 6 },
    },
  } as unknown as FiatOrder;
}

const VERIFIED_LIMIT = 500_000_000n;

describe('naira allowance', () => {
  it('allows an order of exactly the limit and refuses one kobo more', () => {
    const at = (amount: bigint) =>
      checkNairaLimit({
        amountMinor: amount,
        usedMinor: 0n,
        unverifiedLimitMinor: LIMIT,
        verifiedLimitMinor: VERIFIED_LIMIT,
        verified: false,
      }).verificationRequired;
    expect(at(LIMIT)).toBe(false);
    expect(at(LIMIT + 1n)).toBe(true);
  });

  it('counts the last 24 hours so a large amount cannot be split', () => {
    const since = Date.now() - 24 * 3_600_000;
    const used = usedNairaMinor(
      [order(30_000, 'completed'), order(10_000, 'awaiting_payment')],
      since,
      'receive',
    );
    expect(used).toBe(4_000_000n);
    expect(
      checkNairaLimit({
        amountMinor: 1_000_000n,
        usedMinor: used,
        unverifiedLimitMinor: LIMIT,
        verifiedLimitMinor: VERIFIED_LIMIT,
        verified: false,
      }).verificationRequired,
    ).toBe(false);
    expect(
      checkNairaLimit({
        amountMinor: 1_000_100n,
        usedMinor: used,
        unverifiedLimitMinor: LIMIT,
        verifiedLimitMinor: VERIFIED_LIMIT,
        verified: false,
      }).verificationRequired,
    ).toBe(true);
  });

  it('releases orders that ended without money moving, and ignores old and simulated ones', () => {
    const since = Date.now() - 24 * 3_600_000;
    const old = new Date(since - 1000).toISOString();
    expect(
      usedNairaMinor(
        [
          order(20_000, 'failed'),
          order(20_000, 'expired'),
          order(20_000, 'returned'),
          order(20_000, 'completed', old),
          order(20_000, 'completed', undefined, true),
        ],
        since,
        'receive',
      ),
    ).toBe(0n);
  });

  it('keeps adding and sending apart, so a full day of one leaves the other untouched', () => {
    const since = Date.now() - 24 * 3_600_000;
    const orders = [
      order(50_000, 'completed'),
      order(20_000, 'processing', undefined, false, 'send'),
    ];
    expect(usedNairaMinor(orders, since, 'receive')).toBe(LIMIT);
    expect(usedNairaMinor(orders, since, 'send')).toBe(2_000_000n);
    expect(
      checkNairaLimit({
        amountMinor: 3_000_000n,
        usedMinor: usedNairaMinor(orders, since, 'send'),
        unverifiedLimitMinor: LIMIT,
        verifiedLimitMinor: VERIFIED_LIMIT,
        verified: false,
      }).verificationRequired,
    ).toBe(false);
  });

  it('never asks a verified Consumer', () => {
    expect(
      checkNairaLimit({
        amountMinor: 100_000_000n,
        usedMinor: LIMIT,
        unverifiedLimitMinor: LIMIT,
        verifiedLimitMinor: VERIFIED_LIMIT,
        verified: true,
      }).verificationRequired,
    ).toBe(false);
  });

  it('caps a verified Consumer at the verified limit, counted the same way', () => {
    const check = (amount: bigint, used: bigint) =>
      checkNairaLimit({
        amountMinor: amount,
        usedMinor: used,
        unverifiedLimitMinor: LIMIT,
        verifiedLimitMinor: VERIFIED_LIMIT,
        verified: true,
      });
    expect(check(VERIFIED_LIMIT, 0n)).toMatchObject({
      limitReached: false,
      verificationRequired: false,
      limitMinor: VERIFIED_LIMIT.toString(),
    });
    expect(check(VERIFIED_LIMIT + 1n, 0n).limitReached).toBe(true);
    expect(check(1n, VERIFIED_LIMIT).limitReached).toBe(true);
  });

  it('tells an unverified Consumer when verifying would not be enough', () => {
    const past = checkNairaLimit({
      amountMinor: VERIFIED_LIMIT + 1n,
      usedMinor: 0n,
      unverifiedLimitMinor: LIMIT,
      verifiedLimitMinor: VERIFIED_LIMIT,
      verified: false,
    });
    expect(past).toMatchObject({
      limitReached: true,
      verificationRequired: false,
      limitMinor: LIMIT.toString(),
    });
  });

  it('reads the naira side of either direction', () => {
    expect(
      nairaMinorOf({
        debit: { currency: 'USDC', amountMinor: '30000000', decimals: 6 },
        credit: { currency: 'NGN', amountMinor: '4500000', decimals: 2 },
      }),
    ).toBe(4_500_000n);
  });
});

describe('provider status updates', () => {
  it('moves forward and never reopens a settled order', () => {
    expect(providerFiatStatus('awaiting_payment', 'processing')).toBe(
      'processing',
    );
    expect(providerFiatStatus('processing', 'awaiting_payment')).toBe(
      'processing',
    );
    expect(providerFiatStatus('completed', 'needs_attention')).toBe(
      'completed',
    );
    expect(providerFiatStatus('failed', 'completed')).toBe('failed');
  });

  it('lets a deposit paid after the app window still complete', () => {
    expect(providerFiatStatus('expired', 'processing')).toBe('processing');
    expect(providerFiatStatus('expired', 'completed')).toBe('completed');
    expect(providerFiatStatus('processing', 'expired')).toBe('processing');
  });

  it('keeps a refund in progress until it is returned', () => {
    expect(providerFiatStatus('return_pending', 'processing')).toBe(
      'return_pending',
    );
    expect(providerFiatStatus('return_pending', 'returned')).toBe('returned');
  });
});
