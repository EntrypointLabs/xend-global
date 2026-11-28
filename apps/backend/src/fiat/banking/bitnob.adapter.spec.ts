import { createHmac } from 'node:crypto';
import { BankAccountRefused } from './account-refusal';
import {
  BitnobAdapter,
  BitnobError,
  parseBitnobEvent,
  verifyBitnobWebhook,
} from './bitnob.adapter';

type Body = Record<string, unknown> | null;
type Handler = (
  method: string,
  path: string,
  body: Body,
) => Response | Promise<Response>;

const HOST = 'https://api.bitnob.com';
const VAULT = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const identity = {
  reference: 'request-1',
  accountReference: 'xna0123456789abcdef01',
  firstName: 'Adaeze',
  lastName: 'Okafor',
  email: 'Adaeze.Okafor@example.com',
  bvn: '22200000000',
  dateOfBirth: '1990-04-12',
  phoneNumber: '+234 800 000 0001',
};
const customer = {
  id: 'customer-1',
  email: 'adaeze.okafor@example.com',
  first_name: 'Adaeze',
  last_name: 'Okafor',
  date_of_birth: '1990-04-12',
  phone_number: '8000000001',
  id_type: 'bvn',
  id_number: '22200000000',
};
const virtualAccount = {
  id: 'va-1',
  reference: identity.accountReference,
  customer_id: 'customer-1',
  currency: 'NGN',
  status: 'active',
  account_number: '9900000001',
  account_name: 'Adaeze Okafor',
  bank_name: 'Sandbox Bank',
};

const ok = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: true, data }), { status });
const refuse = (status: number, code: string) =>
  new Response(
    JSON.stringify({ status, code, detail: 'not shown to anyone' }),
    {
      status,
    },
  );

function setup(handler: Handler, environment = 'sandbox') {
  const calls: { method: string; path: string; body: Body; raw: string }[] = [];
  const transport = jest.fn((url: string, init: RequestInit) => {
    const raw = typeof init.body === 'string' ? init.body : '';
    const path = url.slice(HOST.length);
    const body = raw ? (JSON.parse(raw) as Body) : null;
    const method = init.method ?? 'GET';
    calls.push({ method, path, body, raw });
    return path === '/api/whoami'
      ? Promise.resolve(ok({ environment }))
      : Promise.resolve(handler(method, path, body));
  });
  const adapter = new BitnobAdapter(
    { clientId: 'client-1', clientSecret: 'secret-1' },
    transport,
  );
  const sent = () => calls.filter((call) => call.path !== '/api/whoami');
  return { adapter, calls, sent, transport };
}

const opensAccount: Handler = (method, path) => {
  if (path === '/api/customers') return ok(customer, 201);
  if (path === '/api/virtual-accounts')
    return ok({ virtual_account: virtualAccount }, 201);
  throw new Error(`unexpected ${method} ${path}`);
};

describe('Bitnob adapter', () => {
  it('needs both credentials and only talks to Bitnob', () => {
    expect(
      () => new BitnobAdapter({ clientId: 'client-1', clientSecret: ' ' }),
    ).toThrow('BITNOB_INCOMPLETE_AUTH');
    expect(
      () =>
        new BitnobAdapter({
          clientId: 'client-1',
          clientSecret: 'secret-1',
          baseUrl: 'https://example.com',
        }),
    ).toThrow('BITNOB_UNKNOWN_HOST');
  });

  it('signs the exact bytes it sends, and an empty string for a read', async () => {
    const { adapter, transport } = setup(opensAccount);
    await adapter.createAccount(identity);
    for (const [url, init] of transport.mock.calls) {
      const headers = init.headers as Record<string, string>;
      const payload = typeof init.body === 'string' ? init.body : '';
      expect(headers['X-Auth-Client']).toBe('client-1');
      expect(headers['X-Auth-Nonce']).toMatch(/^[0-9a-f]{32}$/);
      expect(headers['X-Auth-Timestamp']).toMatch(/^\d{10}$/);
      expect(headers['X-Auth-Signature']).toBe(
        createHmac('sha256', 'secret-1')
          .update(
            `client-1:${headers['X-Auth-Timestamp']}:${headers['X-Auth-Nonce']}:${payload}`,
          )
          .digest('hex'),
      );
      expect(init.redirect).toBe('error');
      if (url.endsWith('/api/whoami')) expect(payload).toBe('');
    }
    expect(JSON.stringify(transport.mock.calls)).not.toContain('secret-1');
  });

  it('refuses live keys before any other request is made', async () => {
    const { adapter, sent } = setup(opensAccount, 'live');
    await expect(adapter.createAccount(identity)).rejects.toThrow(
      'BITNOB_LIVE_KEYS_REFUSED',
    );
    await expect(adapter.companyBalance('NGN')).rejects.toThrow(
      'BITNOB_LIVE_KEYS_REFUSED',
    );
    await expect(
      adapter.withdrawUsdc({
        reference: 'w-1',
        amountMinor: '1000000',
        address: VAULT,
      }),
    ).rejects.toThrow('BITNOB_LIVE_KEYS_REFUSED');
    expect(sent()).toEqual([]);
  });

  describe('opening a naira account', () => {
    it('registers the person, then opens one account under our reference', async () => {
      const { adapter, sent } = setup(opensAccount);
      expect(await adapter.createAccount(identity)).toEqual({
        provider: 'bitnob',
        reference: identity.accountReference,
        accountNumber: '9900000001',
        accountName: 'Adaeze Okafor',
        bankName: 'Sandbox Bank',
        currency: 'NGN',
        custody: 'pooled',
        providerAccountId: 'va-1',
        providerCustomerId: 'customer-1',
      });
      expect(sent().map((call) => `${call.method} ${call.path}`)).toEqual([
        'POST /api/customers',
        'POST /api/virtual-accounts',
      ]);
      expect(sent()[0].body).toEqual({
        email: 'adaeze.okafor@example.com',
        customer_type: 'individual',
        first_name: 'Adaeze',
        last_name: 'Okafor',
        date_of_birth: '1990-04-12',
        phone_number: '8000000001',
        dial_code: '+234',
        id_type: 'bvn',
        id_number: '22200000000',
        country: 'NGA',
      });
      expect(sent()[1].body).toEqual({
        reference: identity.accountReference,
        currency: 'NGN',
        customer_id: 'customer-1',
      });
    });

    it.each(['08000000001', '8000000001', '2348000000001'])(
      'accepts the phone number written as %s',
      async (phoneNumber) => {
        const { adapter, sent } = setup(opensAccount);
        await adapter.createAccount({ ...identity, phoneNumber });
        expect(sent()[0].body).toMatchObject({ phone_number: '8000000001' });
      },
    );

    it.each([
      { bvn: undefined },
      { bvn: '2220000000' },
      { dateOfBirth: undefined },
      { dateOfBirth: '1990-02-30' },
      { dateOfBirth: '12/04/1990' },
      { phoneNumber: undefined },
      { phoneNumber: '+44 7700 900123' },
      { firstName: '  ' },
    ])(
      'asks for complete details before contacting Bitnob: %o',
      async (gap) => {
        const { adapter, calls } = setup(opensAccount);
        await expect(
          adapter.createAccount({ ...identity, ...gap }),
        ).rejects.toMatchObject({ reason: 'identity_incomplete' });
        expect(calls).toEqual([]);
      },
    );

    it.each([
      { email: 'someone.else@example.com' },
      { phone_number: '8000000009' },
      { id_number: '22200000009' },
      { id_number: undefined },
    ])(
      'opens nothing on a record that is partly someone else: %o',
      async (other) => {
        const { adapter, sent } = setup((method, path) =>
          path === '/api/customers'
            ? ok({ ...customer, ...other }, 201)
            : opensAccount(method, path, null),
        );
        const attempt = adapter.createAccount(identity);
        await expect(attempt).rejects.toBeInstanceOf(BankAccountRefused);
        await expect(attempt).rejects.toMatchObject({
          reason: 'details_in_use',
        });
        expect(sent().map((call) => call.path)).toEqual(['/api/customers']);
      },
    );

    it('corrects the name and birth date on the same person before opening', async () => {
      const { adapter, sent } = setup((method, path) => {
        if (path === '/api/customers')
          return ok(
            { ...customer, first_name: 'Ada', date_of_birth: '1990-04-21' },
            201,
          );
        if (method === 'PUT') return ok({ ...customer });
        return opensAccount(method, path, null);
      });
      await adapter.createAccount(identity);
      expect(sent().map((call) => `${call.method} ${call.path}`)).toEqual([
        'POST /api/customers',
        'PUT /api/customers/customer-1',
        'POST /api/virtual-accounts',
      ]);
      expect(sent()[1].body).toEqual({
        first_name: 'Adaeze',
        last_name: 'Okafor',
        date_of_birth: '1990-04-12',
      });
    });

    it('treats an accented name Bitnob stored without accents as the same name', async () => {
      const { adapter, sent } = setup(opensAccount);
      await adapter.createAccount({ ...identity, firstName: 'Adaézé' });
      expect(sent().some((call) => call.method === 'PUT')).toBe(false);
    });

    it.each([
      [400, 'VIRTUAL_ACCOUNT_INVALID_INPUT', 'identity_mismatch'],
      [503, 'BVN_VERIFICATION_UNAVAILABLE', 'verification_unavailable'],
      [503, 'BVN_PROVIDER_UNAVAILABLE', 'verification_unavailable'],
      [403, 'FEATURE_NOT_ENABLED', 'unavailable'],
      [422, 'PROCESSING_ERROR', 'provider_refused'],
      [422, 'PROVIDER_ERROR', 'provider_refused'],
    ])(
      'reports %i %s as a refusal the person can act on',
      async (status, code, reason) => {
        const { adapter } = setup((method, path) =>
          path === '/api/virtual-accounts'
            ? refuse(status, code)
            : opensAccount(method, path, null),
        );
        await expect(adapter.createAccount(identity)).rejects.toMatchObject({
          reason,
        });
      },
    );

    it.each([
      ['a dropped connection', () => Promise.reject(new Error('timeout'))],
      ['a server error', () => refuse(500, 'INTERNAL_ERROR')],
      ['a request timeout', () => refuse(408, 'TIMEOUT')],
      ['an unreadable success', () => new Response('<html>', { status: 201 })],
    ])('never repeats an open that ended in %s', async (_label, respond) => {
      const { adapter, sent } = setup((method, path) =>
        path === '/api/virtual-accounts'
          ? respond()
          : opensAccount(method, path, null),
      );
      const attempt = adapter.createAccount(identity);
      await expect(attempt).rejects.toBeInstanceOf(BitnobError);
      await expect(attempt).rejects.toMatchObject({
        code: 'BITNOB_SUBMISSION_UNCERTAIN',
        uncertain: true,
      });
      expect(
        sent().filter((call) => call.path === '/api/virtual-accounts'),
      ).toHaveLength(1);
    });

    it('keeps a reference clash uncertain, since the first attempt may be finishing', async () => {
      const { adapter } = setup((method, path) =>
        path === '/api/virtual-accounts'
          ? refuse(409, 'DUPLICATE_REFERENCE')
          : opensAccount(method, path, null),
      );
      await expect(adapter.createAccount(identity)).rejects.toMatchObject({
        code: 'BITNOB_DUPLICATE_REFERENCE',
        uncertain: true,
      });
    });

    it.each([
      { reference: 'another-reference' },
      { customer_id: 'customer-2' },
      { currency: 'KES' },
      { account_number: '99000' },
    ])(
      'does not accept an account that is not the one asked for: %o',
      async (other) => {
        const { adapter } = setup((method, path) =>
          path === '/api/virtual-accounts'
            ? ok({ virtual_account: { ...virtualAccount, ...other } }, 201)
            : opensAccount(method, path, null),
        );
        await expect(adapter.createAccount(identity)).rejects.toMatchObject({
          code: 'BITNOB_ACCOUNT_MISMATCH',
          uncertain: true,
        });
      },
    );

    it('waits for an account that is not active yet', async () => {
      const { adapter } = setup((method, path) =>
        path === '/api/virtual-accounts'
          ? ok({ virtual_account: { ...virtualAccount, status: 'pending' } })
          : opensAccount(method, path, null),
      );
      await expect(adapter.createAccount(identity)).rejects.toMatchObject({
        code: 'BITNOB_ACCOUNT_NOT_ACTIVE',
        uncertain: true,
      });
    });

    it('reads an account back by Bitnob id', async () => {
      const { adapter } = setup(() => ok({ virtual_account: virtualAccount }));
      expect(await adapter.getAccount('va-1')).toMatchObject({
        reference: identity.accountReference,
        accountNumber: '9900000001',
        providerAccountId: 'va-1',
      });
      await expect(adapter.getAccount('va-2')).rejects.toThrow(
        'BITNOB_ACCOUNT_MISMATCH',
      );
    });
  });

  describe('reading a deposit back', () => {
    const credit = {
      id: 'row-1',
      transaction_id: 'tx-1',
      virtual_account_id: 'va-1',
      type: 'credit',
      currency: 'NGN',
      amount: '5000000',
      status: 'completed',
      reference: 'DEP_1',
      created_at: '2026-11-25T10:00:00Z',
    };

    it('finds the transaction on the account it was paid into', async () => {
      const { adapter, sent } = setup(() =>
        ok({ transactions: [{ ...credit, transaction_id: 'tx-0' }, credit] }),
      );
      expect(await adapter.findDeposit('va-1', 'tx-1')).toEqual({
        transactionId: 'tx-1',
        virtualAccountId: 'va-1',
        amountMinor: '5000000',
        currency: 'NGN',
        status: 'succeeded',
        reference: 'DEP_1',
        createdAt: '2026-11-25T10:00:00Z',
      });
      expect(sent()[0].path).toBe(
        '/api/virtual-accounts/va-1/transactions?limit=100&offset=0',
      );
    });

    it('says so when the account has no such transaction', async () => {
      const { adapter } = setup(() => ok({ transactions: [credit] }));
      expect(await adapter.findDeposit('va-1', 'tx-missing')).toBeNull();
    });

    it.each([
      { virtual_account_id: 'va-2' },
      { type: 'debit' },
      { currency: 'KES' },
    ])(
      'rejects a transaction that is not a naira credit there: %o',
      async (other) => {
        const { adapter } = setup(() =>
          ok({ transactions: [{ ...credit, ...other }] }),
        );
        await expect(adapter.findDeposit('va-1', 'tx-1')).rejects.toThrow(
          'BITNOB_DEPOSIT_MISMATCH',
        );
      },
    );

    it('does not report an unsettled deposit as money', async () => {
      const { adapter } = setup(() =>
        ok({ transactions: [{ ...credit, status: 'reversed' }] }),
      );
      expect(await adapter.findDeposit('va-1', 'tx-1')).toMatchObject({
        status: 'unknown',
      });
    });

    it('stops rather than call a deposit missing on a very long history', async () => {
      const page = Array.from({ length: 100 }, (_, index) => ({
        ...credit,
        transaction_id: `other-${index}`,
      }));
      const { adapter, sent } = setup(() => ok({ transactions: page }));
      await expect(adapter.findDeposit('va-1', 'tx-1')).rejects.toThrow(
        'BITNOB_DEPOSIT_SCAN_EXHAUSTED',
      );
      expect(sent()).toHaveLength(10);
    });

    it('lists the newest deposits on an account, settled or not', async () => {
      const { adapter, sent } = setup(() =>
        ok({
          transactions: [
            credit,
            { ...credit, transaction_id: 'tx-2', status: 'pending' },
          ],
        }),
      );
      expect(
        (await adapter.recentDeposits('va-1')).map((deposit) => [
          deposit.transactionId,
          deposit.status,
          deposit.amountMinor,
        ]),
      ).toEqual([
        ['tx-1', 'succeeded', '5000000'],
        ['tx-2', 'pending', '5000000'],
      ]);
      expect(sent()[0].path).toBe(
        '/api/virtual-accounts/va-1/transactions?limit=100&offset=0',
      );
    });

    it('distrusts a whole page that holds another account or a debit', async () => {
      for (const other of [{ virtual_account_id: 'va-2' }, { type: 'debit' }]) {
        const { adapter } = setup(() =>
          ok({ transactions: [credit, { ...credit, ...other }] }),
        );
        await expect(adapter.recentDeposits('va-1')).rejects.toThrow(
          'BITNOB_DEPOSIT_MISMATCH',
        );
      }
    });

    it('stops when two deposits share one transaction id, which would lose one of them', async () => {
      const { adapter } = setup(() =>
        ok({ transactions: [credit, { ...credit, id: 'row-2' }] }),
      );
      await expect(adapter.findDeposit('va-1', 'tx-1')).rejects.toThrow(
        'BITNOB_DEPOSIT_AMBIGUOUS',
      );
      await expect(adapter.recentDeposits('va-1')).rejects.toThrow(
        'BITNOB_DEPOSIT_AMBIGUOUS',
      );
    });

    it('triggers a sandbox deposit', async () => {
      const { adapter, sent } = setup(() =>
        ok({ transaction: { transaction_id: 'tx-9', amount: '1000000' } }),
      );
      expect(await adapter.simulateDeposit('va-1', 'sim-1')).toEqual({
        transactionId: 'tx-9',
        amountMinor: '1000000',
      });
      expect(sent()[0]).toMatchObject({
        path: '/api/virtual-accounts/va-1/simulate-deposit',
        body: { idempotency_key: 'sim-1' },
      });
    });
  });

  describe('converting naira to USDC', () => {
    const soon = () => new Date(Date.now() + 30_000).toISOString();
    const quoted = (exchange: Record<string, unknown> = {}) => ({
      quote: {
        id: 'quote-1',
        price: '1563.9196',
        expires_at: soon(),
        exchange: {
          send_currency: 'NGN',
          send_quantity: '50000.00',
          receive_currency: 'USDC',
          receive_quantity: '31.9710685',
          ...exchange,
        },
      },
    });
    const quote = {
      reference: 'quote-1',
      quantity: '50000.00',
      price: '1563.9196',
      expiresAt: soon(),
      debitNgnMinor: '5000000',
      creditUsdcMinor: '31971068',
    };
    const order = {
      id: 'order-1',
      reference: 'conv-1',
      base_currency: 'NGN',
      quote_currency: 'USDC',
      side: 'SELL',
      status: 'filled',
      filled_quantity: '31.971068',
    };

    it('quotes the sale of an exact naira amount, rounding the USDC down', async () => {
      const { adapter, sent } = setup(() => ok(quoted()));
      expect(await adapter.quoteNairaToUsdc('5000000')).toMatchObject({
        reference: 'quote-1',
        quantity: '50000.00',
        price: '1563.9196',
        debitNgnMinor: '5000000',
        creditUsdcMinor: '31971068',
      });
      expect(sent()[0]).toMatchObject({
        path: '/api/trading/quotes',
        body: {
          base_currency: 'NGN',
          quote_currency: 'USDC',
          side: 'sell',
          quantity: '50000.00',
        },
      });
    });

    it.each([
      { send_quantity: '49999.99' },
      { send_quantity: '50000.001' },
      { send_currency: 'USDT' },
      { receive_currency: 'USDT' },
      { receive_quantity: '0.0000001' },
    ])('rejects a quote for something else: %o', async (exchange) => {
      const { adapter } = setup(() => ok(quoted(exchange)));
      await expect(adapter.quoteNairaToUsdc('5000000')).rejects.toThrow(
        'BITNOB_QUOTE_MISMATCH',
      );
    });

    it('rejects a quote that has already lapsed', async () => {
      const { adapter } = setup(() => {
        const stale = quoted();
        stale.quote.expires_at = new Date(Date.now() - 1000).toISOString();
        return ok(stale);
      });
      await expect(adapter.quoteNairaToUsdc('5000000')).rejects.toThrow(
        'BITNOB_QUOTE_MISMATCH',
      );
    });

    it.each(['0', '-5', '50.5', '05'])(
      'does not quote the amount %s',
      async (amountMinor) => {
        const { adapter, calls } = setup(() => ok(quoted()));
        await expect(adapter.quoteNairaToUsdc(amountMinor)).rejects.toThrow(
          'BITNOB_INVALID_AMOUNT',
        );
        expect(calls).toEqual([]);
      },
    );

    it('fills the quote under our reference and reports the USDC received', async () => {
      const { adapter, sent } = setup(() => ok({ order }, 201));
      expect(
        await adapter.convertNairaToUsdc({ reference: 'conv-1', quote }),
      ).toEqual({
        providerReference: 'order-1',
        status: 'succeeded',
        creditUsdcMinor: '31971068',
      });
      expect(sent()[0].body).toEqual({
        base_currency: 'NGN',
        quote_currency: 'USDC',
        side: 'sell',
        quantity: '50000.00',
        price: '1563.9196',
        quote_id: 'quote-1',
        reference: 'conv-1',
      });
    });

    it.each([
      [{ status: 'pending', filled_quantity: '0' }, 'pending'],
      [{ status: 'failed', filled_quantity: '0' }, 'failed'],
      [{ status: 'rejected' }, 'failed'],
      [{ status: 'filled', filled_quantity: '0' }, 'unknown'],
      [{ status: 'something-new' }, 'unknown'],
    ])('never invents USDC for the order state %o', async (state, status) => {
      const { adapter } = setup(() => ok({ order: { ...order, ...state } }));
      expect(
        await adapter.convertNairaToUsdc({ reference: 'conv-1', quote }),
      ).toMatchObject({ status, creditUsdcMinor: null });
    });

    it('treats an order for another reference or pair as unresolved', async () => {
      for (const other of [
        { reference: 'conv-2' },
        { quote_currency: 'USDT' },
      ]) {
        const { adapter } = setup(() => ok({ order: { ...order, ...other } }));
        await expect(
          adapter.convertNairaToUsdc({ reference: 'conv-1', quote }),
        ).rejects.toMatchObject({
          code: 'BITNOB_CONVERSION_MISMATCH',
          uncertain: true,
        });
      }
    });

    it('tells a lapsed quote, which moved nothing, from a lost answer', async () => {
      const lapsed = setup(() => refuse(422, 'PRECONDITION_FAILED'));
      await expect(
        lapsed.adapter.convertNairaToUsdc({ reference: 'conv-1', quote }),
      ).rejects.toMatchObject({
        code: 'BITNOB_PRECONDITION_FAILED',
        uncertain: false,
      });
      const lost = setup(() => refuse(503, 'SERVICE_UNAVAILABLE'));
      await expect(
        lost.adapter.convertNairaToUsdc({ reference: 'conv-1', quote }),
      ).rejects.toMatchObject({ uncertain: true });
      expect(lost.sent()).toHaveLength(1);
    });

    it('reads an order back by Bitnob id, which carries no reference', async () => {
      const { adapter, sent } = setup(() =>
        ok({ order: { ...order, reference: '' } }),
      );
      expect(await adapter.getConversion('order-1')).toEqual({
        providerReference: 'order-1',
        status: 'succeeded',
        creditUsdcMinor: '31971068',
      });
      expect(sent()[0].path).toBe('/api/trading/orders/order-1');
    });
  });

  describe('sending USDC to a Solana address', () => {
    const request = {
      reference: 'wd-1',
      amountMinor: '31971068',
      address: VAULT,
    };
    const accepted = {
      reference: 'wd-1',
      amount: '31971068',
      currency: 'USDC',
      chain: 'solana',
      address: VAULT,
      status: 'pending',
      transaction_id: 'ledger-1',
      transfer_id: 'transfer-1',
    };

    it('sends base units on Solana under a reference used once', async () => {
      const { adapter, sent } = setup(() => ok(accepted, 201));
      expect(await adapter.withdrawUsdc(request)).toEqual({
        reference: 'wd-1',
        providerReference: 'ledger-1',
        status: 'pending',
        amountMinor: '31971068',
        feeMinor: null,
      });
      expect(sent()[0]).toMatchObject({
        path: '/api/withdrawals',
        body: {
          amount: '31971068',
          chain: 'solana',
          currency: 'USDC',
          reference: 'wd-1',
          to_address: VAULT,
        },
      });
    });

    it.each([
      [
        { address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' },
        'BITNOB_INVALID_ADDRESS',
      ],
      [{ address: '' }, 'BITNOB_INVALID_ADDRESS'],
      [{ amountMinor: '0' }, 'BITNOB_INVALID_AMOUNT'],
      [{ amountMinor: '31.97' }, 'BITNOB_INVALID_AMOUNT'],
    ])('sends nothing for %o', async (other, code) => {
      const { adapter, calls } = setup(() => ok(accepted, 201));
      await expect(
        adapter.withdrawUsdc({ ...request, ...other }),
      ).rejects.toThrow(code);
      expect(calls).toEqual([]);
    });

    it.each([
      { address: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T' },
      { amount: '31971069' },
      { chain: 'ethereum' },
      { currency: 'USDT' },
    ])('treats an acceptance that differs as unresolved: %o', async (other) => {
      const { adapter } = setup(() => ok({ ...accepted, ...other }, 201));
      await expect(adapter.withdrawUsdc(request)).rejects.toMatchObject({
        code: 'BITNOB_WITHDRAWAL_MISMATCH',
        uncertain: true,
      });
    });

    it('points a repeated reference at the first attempt instead of sending twice', async () => {
      const { adapter, sent } = setup(() => refuse(409, 'DUPLICATE_KEY_ERROR'));
      await expect(adapter.withdrawUsdc(request)).rejects.toMatchObject({
        code: 'BITNOB_DUPLICATE_KEY_ERROR',
        uncertain: true,
      });
      expect(sent()).toHaveLength(1);
    });

    it('reports a refusal that moved nothing as final', async () => {
      const { adapter } = setup(() => refuse(422, 'INSUFFICIENT_FUNDS'));
      await expect(adapter.withdrawUsdc(request)).rejects.toMatchObject({
        code: 'BITNOB_INSUFFICIENT_FUNDS',
        uncertain: false,
      });
    });

    it('reads a withdrawal back by our reference', async () => {
      const { adapter, sent } = setup(() =>
        ok({
          reference: 'wd-1',
          currency: 'USDC',
          side: 'Debit',
          state: 'SETTLED',
          amount: '31971068',
          fee: '10000',
          transaction_id: 'ledger-1',
        }),
      );
      expect(await adapter.getWithdrawal('wd-1')).toEqual({
        reference: 'wd-1',
        providerReference: 'ledger-1',
        status: 'succeeded',
        amountMinor: '31971068',
        feeMinor: '10000',
      });
      expect(sent()[0].path).toBe('/api/transactions/wd-1');
    });

    it('knows the difference between no withdrawal and an unreadable one', async () => {
      const missing = setup(() => refuse(404, 'NOT_FOUND'));
      expect(await missing.adapter.getWithdrawal('wd-1')).toBeNull();
      const down = setup(() => refuse(503, 'SERVICE_UNAVAILABLE'));
      await expect(down.adapter.getWithdrawal('wd-1')).rejects.toMatchObject({
        code: 'BITNOB_UNAVAILABLE',
        uncertain: false,
      });
      const other = setup(() =>
        ok({
          reference: 'wd-1',
          currency: 'USDT',
          state: 'SETTLED',
          amount: '1',
          transaction_id: 'ledger-1',
        }),
      );
      await expect(other.adapter.getWithdrawal('wd-1')).rejects.toThrow(
        'BITNOB_WITHDRAWAL_MISMATCH',
      );
    });

    it('does not read an unfamiliar ledger state as settled', async () => {
      const { adapter } = setup(() =>
        ok({
          reference: 'wd-1',
          currency: 'USDC',
          state: 'REVERSING',
          amount: '31971068',
          transaction_id: 'ledger-1',
        }),
      );
      expect(await adapter.getWithdrawal('wd-1')).toMatchObject({
        status: 'unknown',
      });
    });
  });

  it('reads the company balance in minor units', async () => {
    const { adapter, sent } = setup(() =>
      ok({
        currency: 'NGN',
        available_balance: '4000000',
        pending_balance: '0',
        total_balance: '4000000',
      }),
    );
    expect(await adapter.companyBalance('NGN')).toMatchObject({
      currency: 'NGN',
      availableMinor: '4000000',
      pendingMinor: '0',
      totalMinor: '4000000',
    });
    expect(sent()[0].path).toBe('/api/balances/NGN');
  });

  it('reports rejected credentials and rate limits as nothing sent', async () => {
    for (const [status, code] of [
      [401, 'BITNOB_AUTH_REJECTED'],
      [429, 'BITNOB_RATE_LIMITED'],
    ] as const) {
      const { adapter } = setup(() => refuse(status, 'ANYTHING'));
      await expect(
        adapter.withdrawUsdc({
          reference: 'wd-1',
          amountMinor: '1000000',
          address: VAULT,
        }),
      ).rejects.toMatchObject({ code, uncertain: false });
    }
  });

  it('reads the error code from either response shape', async () => {
    const { adapter } = setup(
      () =>
        new Response(
          JSON.stringify({
            success: false,
            error: { code: 'INVALID_AMOUNT', message: 'below minimum' },
          }),
          { status: 400 },
        ),
    );
    await expect(adapter.quoteNairaToUsdc('100')).rejects.toThrow(
      'BITNOB_INVALID_AMOUNT',
    );
  });
});

describe('Bitnob webhooks', () => {
  const secret = 'webhook-secret';
  const sign = (body: string, key = secret) =>
    createHmac('sha512', key).update(body).digest('hex');
  const deposit = JSON.stringify({
    event: 'virtual_account.deposit.success',
    event_id: 'event-1',
    data: {
      amount: '5000000',
      currency: 'NGN',
      transaction_id: 'tx-1',
      provider_transaction_id: 'bank-1',
      reference: 'DEP_1',
      virtual_account_id: 'va-1',
    },
  });

  it('accepts only the exact bytes signed with the webhook secret', () => {
    const body = Buffer.from(deposit);
    expect(verifyBitnobWebhook(body, sign(deposit), secret)).toBe(true);
    expect(verifyBitnobWebhook(body, sign(deposit).toUpperCase(), secret)).toBe(
      true,
    );
    expect(
      verifyBitnobWebhook(
        Buffer.from(deposit.replace('5000000', '9000000')),
        sign(deposit),
        secret,
      ),
    ).toBe(false);
    expect(
      verifyBitnobWebhook(body, sign(deposit, 'client-secret'), secret),
    ).toBe(false);
    expect(verifyBitnobWebhook(body, undefined, secret)).toBe(false);
    expect(verifyBitnobWebhook(body, sign(deposit), '')).toBe(false);
    expect(verifyBitnobWebhook(body, 'é'.repeat(128), secret)).toBe(false);
  });

  it('reads a naira deposit', () => {
    expect(parseBitnobEvent(Buffer.from(deposit))).toEqual({
      kind: 'deposit',
      eventId: 'event-1',
      virtualAccountId: 'va-1',
      transactionId: 'tx-1',
      reference: 'DEP_1',
      amountMinor: '5000000',
    });
  });

  it('leaves mobile money collections in other currencies alone', () => {
    expect(
      parseBitnobEvent(Buffer.from(deposit.replace('"NGN"', '"KES"'))),
    ).toEqual({
      kind: 'ignored',
      eventId: 'event-1',
      event: 'virtual_account.deposit.success',
    });
  });

  it('takes only the outcome and reference from a trade, never its amounts', () => {
    const trade = (event: string) =>
      Buffer.from(
        JSON.stringify({
          event,
          event_id: 'event-2',
          data: {
            reference: 'conv-1',
            inputAmount: 10000,
            outputAmount: 225000,
          },
        }),
      );
    expect(parseBitnobEvent(trade('trade.completed'))).toEqual({
      kind: 'conversion',
      eventId: 'event-2',
      reference: 'conv-1',
      status: 'succeeded',
    });
    expect(parseBitnobEvent(trade('trade.failed'))).toMatchObject({
      status: 'failed',
    });
  });

  it('carries the Solana transaction of a finished transfer', () => {
    const transfer = (event: string, hash: string) =>
      Buffer.from(
        JSON.stringify({
          event,
          event_id: 'event-3',
          data: { reference: 'wd-1', hash, amount: '31971068' },
        }),
      );
    expect(parseBitnobEvent(transfer('transfer.success', 'sig-1'))).toEqual({
      kind: 'withdrawal',
      eventId: 'event-3',
      reference: 'wd-1',
      status: 'succeeded',
      signature: 'sig-1',
    });
    expect(parseBitnobEvent(transfer('transfer.failed', ''))).toMatchObject({
      status: 'failed',
      signature: null,
    });
  });

  it('ignores events it has no use for and rejects what it cannot read', () => {
    expect(
      parseBitnobEvent(
        Buffer.from(
          JSON.stringify({ event: 'card.created', event_id: 'e-4', data: {} }),
        ),
      ),
    ).toEqual({ kind: 'ignored', eventId: 'e-4', event: 'card.created' });
    for (const body of [
      'not json',
      '[]',
      JSON.stringify({ event: 'trade.completed', data: {} }),
      deposit.replace('"5000000"', '"50.5"'),
    ]) {
      expect(() => parseBitnobEvent(Buffer.from(body))).toThrow(
        'BITNOB_INVALID_EVENT',
      );
    }
  });
});
