import { matchRampOrders, type RampTransferRef } from './ramp-activity';
import type { FiatOrder } from './fiat.types';

const OPENED = '2026-11-21T20:55:00.000Z';
const USDC = 'UsdcMint1111';
const run = (t: RampTransferRef[], o: FiatOrder[]) =>
  matchRampOrders(t, o, USDC);

function deposit(overrides: Partial<FiatOrder> = {}): FiatOrder {
  return {
    id: 'ord_dep',
    route: { id: 'paj:ngn-usdc', provider: 'paj', direction: 'receive' },
    quote: {
      debit: { currency: 'NGN', amountMinor: '1000000', decimals: 2 },
      credit: { currency: 'USDC', amountMinor: '6904024', decimals: 6 },
      fees: [],
    },
    status: 'completed',
    instructions: { kind: 'bank_transfer', message: '' },
    createdAt: OPENED,
    updatedAt: OPENED,
    simulation: false,
    ...overrides,
  } as unknown as FiatOrder;
}

function bankSend(overrides: Partial<FiatOrder> = {}): FiatOrder {
  return {
    id: 'ord_send',
    route: { id: 'paycrest:usdc-ngn', provider: 'paycrest', direction: 'send' },
    quote: {
      debit: { currency: 'USDC', amountMinor: '3489354', decimals: 6 },
      credit: { currency: 'NGN', amountMinor: '500000', decimals: 2 },
      fees: [],
    },
    status: 'completed',
    instructions: {
      kind: 'crypto_transfer',
      message: '',
      depositAddress: 'DepositAddr1111',
      depositAmount: { currency: 'USDC', amountMinor: '3512817', decimals: 6 },
      payoutAccountName: 'Ada Okafor',
      payoutBankCode: 'KUDANGPC',
      payoutBankName: 'Kuda Microfinance Bank',
      payoutAccountNumber: '0123456789',
    },
    createdAt: OPENED,
    updatedAt: OPENED,
    simulation: false,
    ...overrides,
  } as unknown as FiatOrder;
}

function transfer(overrides: Partial<RampTransferRef>): RampTransferRef {
  return {
    id: 't1',
    direction: 'RECEIVE',
    mint: USDC,
    toAddress: 'vault',
    signature: 'sig',
    amountRaw: '6904024',
    decimals: 6,
    createdAt: new Date('2026-11-21T20:57:30.000Z'),
    ...overrides,
  };
}

describe('matchRampOrders', () => {
  it('marks the arrival that refunded a bank send, and still names the send', () => {
    const sent = transfer({
      id: 'out',
      direction: 'SEND',
      toAddress: 'DepositAddr1111',
      amountRaw: '3512817',
    });
    const back = transfer({
      id: 'back',
      signature: 'RefundSig111',
      amountRaw: '3489354',
    });
    const matched = run(
      [sent, back],
      [bankSend({ status: 'returned', refundSignature: 'RefundSig111' })],
    );
    expect(matched.get('out')).toMatchObject({ direction: 'send' });
    expect(matched.get('out')?.refund).toBeUndefined();
    expect(matched.get('back')).toMatchObject({
      direction: 'send',
      refund: true,
      counterpartyName: 'Ada Okafor',
    });
  });

  it('names a bank send by its deposit address, with the bank and person', () => {
    const t = transfer({
      direction: 'SEND',
      toAddress: 'DepositAddr1111',
      amountRaw: '3512817',
    });
    const match = run([t], [bankSend()]).get('t1');
    expect(match).toMatchObject({
      direction: 'send',
      fiatAmountMinor: '500000',
      counterpartyName: 'Ada Okafor',
      bankName: 'Kuda Microfinance Bank',
      logoKey: 'kuda',
      accountLast4: '6789',
      feeMinor: '23463',
      orderStatus: 'completed',
    });
    expect(match?.rate).toBe('1432.92');
  });

  it('names a deposit by the signature its partner reported', () => {
    const match = run(
      [transfer({ signature: 'pajSig', amountRaw: '1' })],
      [deposit({ settlementSignature: 'pajSig' })],
    ).get('t1');
    expect(match?.fiatAmountMinor).toBe('1000000');
    expect(match?.rate).toBe('1448.43');
    expect(match?.counterpartyName).toBeNull();
  });

  describe('a deposit that bought another token', () => {
    const USDT = 'UsdtMint1111';
    const usdtDeposit = (overrides: Partial<FiatOrder> = {}) =>
      deposit({
        quote: {
          debit: { currency: 'NGN', amountMinor: '1000000', decimals: 2 },
          credit: {
            currency: 'USDT',
            amountMinor: '6900000',
            decimals: 6,
            mint: USDT,
            estimated: true,
          },
          usdcEquivalent: {
            currency: 'USDC',
            amountMinor: '6904024',
            decimals: 6,
          },
          fees: [],
        } as unknown as FiatOrder['quote'],
        ...overrides,
      });

    it('names the token, with the naira rate from the USDC it was priced at', () => {
      const match = run(
        [transfer({ mint: USDT, signature: 'pajSig', amountRaw: '6880000' })],
        [usdtDeposit({ settlementSignature: 'pajSig' })],
      ).get('t1');
      expect(match).toMatchObject({
        tokenSymbol: 'USDT',
        tokenMint: USDT,
        fiatAmountMinor: '1000000',
        rate: '1448.43',
      });
    });

    it('takes an arrival short of the estimate by the token account rent', () => {
      const match = run(
        [transfer({ mint: USDT, signature: 'unseen', amountRaw: '6500000' })],
        [usdtDeposit({ status: 'processing' })],
      );
      expect(match.get('t1')?.tokenSymbol).toBe('USDT');
    });

    it('never takes a USDC arrival for it', () => {
      const match = run(
        [transfer({ signature: 'pajSig' }), transfer({ id: 't2' })],
        [usdtDeposit({ settlementSignature: 'pajSig', status: 'processing' })],
      );
      expect(match.size).toBe(0);
    });

    it('still names a USDC deposit as USDC', () => {
      const match = run(
        [transfer({ signature: 'pajSig' })],
        [deposit({ settlementSignature: 'pajSig' })],
      ).get('t1');
      expect(match).toMatchObject({ tokenSymbol: 'USDC', tokenMint: null });
    });
  });

  it('names a deposit that arrives before its signature is reported', () => {
    const match = run(
      [transfer({ signature: 'unseen' })],
      [deposit({ status: 'processing' })],
    );
    expect(match.get('t1')?.orderId).toBe('ord_dep');
  });

  it('leaves an ordinary arrival of a different size alone', () => {
    const match = run(
      [transfer({ amountRaw: '5000000' })],
      [deposit({ status: 'processing' })],
    );
    expect(match.size).toBe(0);
  });

  it('does not take an arrival long after the order opened for the naira', () => {
    const match = run(
      [transfer({ createdAt: new Date('2026-11-22T02:00:00.000Z') })],
      [deposit({ status: 'processing' })],
    );
    expect(match.size).toBe(0);
  });

  it('ignores expired orders and simulations', () => {
    expect(run([transfer({})], [deposit({ status: 'expired' })]).size).toBe(0);
    expect(run([transfer({})], [deposit({ simulation: true })]).size).toBe(0);
  });

  it('gives one deposit to one arrival only', () => {
    const match = run(
      [
        transfer({ id: 'a' }),
        transfer({
          id: 'b',
          createdAt: new Date('2026-11-21T20:58:30.000Z'),
        }),
      ],
      [deposit({ status: 'processing' })],
    );
    expect([...match.keys()]).toEqual(['a']);
  });

  it('never takes another token for the naira, even at the quoted size', () => {
    expect(
      run(
        [transfer({ mint: 'EurcMint', signature: 'unseen' })],
        [deposit({ status: 'processing' })],
      ).size,
    ).toBe(0);
  });

  it('shows the naira a bank send actually paid when the partner repriced it', () => {
    const t = transfer({
      direction: 'SEND',
      toAddress: 'DepositAddr1111',
      amountRaw: '3512817',
    });
    const match = run(
      [t],
      [
        bankSend({
          fiatPaid: { currency: 'NGN', amountMinor: '490000', decimals: 2 },
        }),
      ],
    ).get('t1');
    expect(match?.fiatAmountMinor).toBe('490000');
  });

  it('gives a reused deposit address to the order the payment funded', () => {
    const abandoned = bankSend({
      id: 'old',
      status: 'expired',
      createdAt: '2026-11-21T18:00:00.000Z',
      instructions: {
        kind: 'crypto_transfer',
        message: '',
        depositAddress: 'DepositAddr1111',
        depositAmount: {
          currency: 'USDC',
          amountMinor: '9000000',
          decimals: 6,
        },
        payoutAccountName: 'Someone Else',
      },
    } as Partial<FiatOrder>);
    const later = bankSend({
      id: 'later',
      createdAt: '2026-11-21T21:30:00.000Z',
    });
    const paid = transfer({
      direction: 'SEND',
      toAddress: 'DepositAddr1111',
      amountRaw: '3512817',
    });
    expect(
      run([paid], [later, bankSend(), abandoned]).get('t1')?.counterpartyName,
    ).toBe('Ada Okafor');
    expect(run([paid], [abandoned, later]).get('t1')?.counterpartyName).toBe(
      'Someone Else',
    );
  });

  it('carries the bank send outcome apart from the funding leg', () => {
    const t = transfer({
      direction: 'SEND',
      toAddress: 'DepositAddr1111',
      amountRaw: '3512817',
    });
    expect(
      run([t], [bankSend({ status: 'returned' })]).get('t1')?.orderStatus,
    ).toBe('returned');
  });
});
