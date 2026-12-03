/* eslint-disable @typescript-eslint/require-await -- The in-memory store implements an asynchronous persistence contract with atomic synchronous mutations. */
import { ConfigService } from '@nestjs/config';
import { FiatService } from './fiat.service';
import { FiatProviderRegistry } from './fiat-provider.registry';
import { SimulatorFiatProvider } from './providers/simulator-fiat.provider';
import type { FiatStore } from './fiat.repository';
import type { FiatOrder, FiatQuote, StoredFiatOrder } from './fiat.types';
import { FiatError } from './fiat.errors';
import type { FiatVerificationService } from './verification/verification.service';
import { decimalToMinor, minorToDecimal } from './fiat-money';
import type { ServerAnalytics } from '../analytics/server-analytics.service';
import type { FiatReceiveToken, FiatRoute } from './fiat-provider.interface';
import { FiatReceiveTokens, SOLANA_USDC_MINT } from './receive-tokens';

jest.mock('./fiat.repository', () => ({ FIAT_STORE: Symbol('test-store') }));

const copy = <T>(value: T): T => structuredClone(value);
/** Detached reads and atomic uniqueness/event updates, matching the Pg store contract. */
class MemoryStore implements FiatStore {
  quotes = new Map<string, { userId: string; quote: FiatQuote }>();
  orders = new Map<string, StoredFiatOrder>();
  events = new Map<string, string>();
  async saveQuote(userId: string, quote: FiatQuote) {
    this.quotes.set(quote.id, copy({ userId, quote }));
  }
  async quote(userId: string, id: string) {
    const row = this.quotes.get(id);
    return row?.userId === userId ? copy(row.quote) : null;
  }
  async order(userId: string, id: string) {
    const row = this.orders.get(id);
    return row?.userId === userId ? copy(row) : null;
  }
  async byKey(userId: string, key: string) {
    const row = [...this.orders.values()].find(
      (r) => r.userId === userId && r.idempotencyKey === key,
    );
    return row ? copy(row) : null;
  }
  async list(userId: string) {
    return [...this.orders.values()]
      .filter((r) => r.userId === userId)
      .map((r) => copy(r.order));
  }
  async since(userId: string, since: Date) {
    return [...this.orders.values()]
      .filter(
        (r) =>
          r.userId === userId &&
          Date.parse(r.order.createdAt) >= since.getTime(),
      )
      .map((r) => copy(r.order));
  }
  async byProviderReference(provider: string, reference: string) {
    const row = [...this.orders.values()].find(
      (r) =>
        r.providerReference === reference &&
        r.order.route.provider === provider,
    );
    return row ? copy(row) : null;
  }
  async byId(orderId: string) {
    const row = this.orders.get(orderId);
    return row ? copy(row) : null;
  }
  async create(row: StoredFiatOrder) {
    if (
      [...this.orders.values()].some(
        (r) =>
          r.order.quote.id === row.order.quote.id ||
          (r.userId === row.userId && r.idempotencyKey === row.idempotencyKey),
      )
    )
      return false;
    this.orders.set(row.order.id, copy(row));
    return true;
  }
  async save(row: StoredFiatOrder) {
    this.orders.set(row.order.id, copy(row));
  }
  async vault(): Promise<string | null> {
    return null;
  }
  async event(
    userId: string,
    id: string,
    key: string,
    hash: string,
    reduce: (order: FiatOrder) => FiatOrder,
  ) {
    const row = this.orders.get(id);
    if (!row || row.userId !== userId)
      throw new FiatError('ORDER_NOT_FOUND', 'Missing', 404);
    const eventKey = `${id}:${key}`;
    const prior = this.events.get(eventKey);
    if (prior) {
      if (prior !== hash)
        throw new FiatError('IDEMPOTENCY_CONFLICT', 'Conflict', 409);
      return copy(row.order);
    }
    const result = reduce(copy(row.order));
    this.orders.set(id, copy({ ...row, order: result }));
    this.events.set(eventKey, hash);
    return copy(result);
  }
}
const errorCode = (code: string): unknown => {
  const response: unknown = expect.objectContaining({ code });
  return expect.objectContaining({ response });
};

describe('FiatService consumer order lifecycle', () => {
  let service: FiatService;
  let store: MemoryStore;
  let provider: SimulatorFiatProvider;
  let settings: Record<string, string>;
  beforeEach(() => {
    store = new MemoryStore();
    provider = new SimulatorFiatProvider();
    settings = { NODE_ENV: 'test', FIAT_ENABLED_PROVIDERS: 'simulator' };
    const config = { get: (key: string) => settings[key] } as ConfigService;
    service = new FiatService(
      new FiatProviderRegistry([provider], config),
      store,
    );
  });
  const request = (quoteId: string, idempotencyKey = 'create-key') => ({
    quoteId,
    idempotencyKey,
    fields: {},
  });
  const getQuote = () =>
    service.quote('alice', {
      routeId: 'simulator:receive',
      amountMinor: '1000000',
    });
  const event = (
    id: string,
    value: 'payment_received' | 'complete' | 'fail' | 'return' | 'expire',
    key: string = value,
  ) => service.simulate('alice', id, { event: value, idempotencyKey: key });

  it('isolates quotes, orders, listing and state changes by caller', async () => {
    const quote = await getQuote();
    await expect(service.create('bob', request(quote.id))).rejects.toEqual(
      errorCode('QUOTE_NOT_FOUND'),
    );
    const order = await service.create('alice', request(quote.id));
    await expect(service.order('bob', order.id)).rejects.toEqual(
      errorCode('ORDER_NOT_FOUND'),
    );
    await expect(
      service.simulate('bob', order.id, {
        event: 'fail',
        idempotencyKey: 'event-key',
      }),
    ).rejects.toEqual(errorCode('ORDER_NOT_FOUND'));
    expect(await service.list('bob')).toEqual({ orders: [] });
    expect((await service.list('alice')).orders).toHaveLength(1);
  });
  it('rejects expired quotes without calling the provider', async () => {
    const quote = await getQuote();
    quote.expiresAt = new Date(0).toISOString();
    await store.saveQuote('alice', quote);
    const create = jest.spyOn(provider, 'createOrder');
    await expect(service.create('alice', request(quote.id))).rejects.toEqual(
      errorCode('QUOTE_EXPIRED'),
    );
    expect(create).not.toHaveBeenCalled();
    expect(store.orders.size).toBe(0);
  });
  afterEach(() => jest.restoreAllMocks());
  it.each(['debit', 'credit', 'negative-fee', 'fee-decimals'])(
    'rejects provider monetary unit corruption: %s',
    async (invalid) => {
      const route = (await provider.routes())[0];
      const quote = await provider.quote(route, '1000000');
      if (invalid === 'debit') quote.debit.decimals = 6;
      if (invalid === 'credit') quote.credit.decimals = 2;
      if (invalid === 'negative-fee')
        quote.fees = [{ currency: 'NGN', amountMinor: '-1', decimals: 2 }];
      if (invalid === 'fee-decimals')
        quote.fees = [{ currency: 'NGN', amountMinor: '1', decimals: 6 }];
      jest.spyOn(provider, 'quote').mockResolvedValue(quote);
      await expect(getQuote()).rejects.toEqual(
        errorCode('INVALID_PROVIDER_QUOTE'),
      );
      expect(store.quotes.size).toBe(0);
    },
  );
  it('rechecks quote expiry after asynchronous route discovery', async () => {
    const quote = await getQuote();
    const routes = await provider.routes();
    const clock = jest.spyOn(Date, 'now');
    jest.spyOn(provider, 'routes').mockImplementation(() => {
      clock.mockReturnValue(Date.parse(quote.expiresAt) + 1);
      return Promise.resolve(routes);
    });
    const create = jest.spyOn(provider, 'createOrder');
    await expect(service.create('alice', request(quote.id))).rejects.toEqual(
      errorCode('QUOTE_EXPIRED'),
    );
    expect(create).not.toHaveBeenCalled();
    expect(store.orders.size).toBe(0);
  });
  it('recovers a creation left behind by a crash without issuing another provider order', async () => {
    const quote = await getQuote();
    const order = await service.create('alice', request(quote.id));
    const row = store.orders.get(order.id)!;
    row.order.status = 'creating';
    row.order.createdAt = new Date(Date.now() - 31_000).toISOString();
    row.providerReference = null;
    const create = jest.spyOn(provider, 'createOrder');
    expect((await service.order('alice', order.id)).status).toBe(
      'needs_attention',
    );
    expect(store.orders.get(order.id)?.order.status).toBe('needs_attention');
    expect((await service.create('alice', request(quote.id))).status).toBe(
      'needs_attention',
    );
    expect(create).not.toHaveBeenCalled();
    expect(store.events.size).toBe(1);
  });
  it('expires stored payment instructions on read and preserves late funding for review', async () => {
    const order = await service.create('alice', request((await getQuote()).id));
    store.orders.get(order.id)!.order.instructions.expiresAt = new Date(
      0,
    ).toISOString();
    expect((await service.order('alice', order.id)).status).toBe('expired');
    expect((await event(order.id, 'payment_received')).status).toBe(
      'needs_attention',
    );
  });
  it('makes concurrent identical requests create only one provider order', async () => {
    const quote = await getQuote();
    const create = jest.spyOn(provider, 'createOrder');
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        service.create('alice', request(quote.id)),
      ),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect((await service.create('alice', request(quote.id))).status).toBe(
      'awaiting_payment',
    );
  });
  it('rejects a reused request key with changed payload and a second key for one quote', async () => {
    const quote = await getQuote();
    await service.create('alice', request(quote.id));
    await expect(
      service.create('alice', {
        ...request(quote.id),
        fields: { changed: 'yes' },
      }),
    ).rejects.toEqual(errorCode('IDEMPOTENCY_CONFLICT'));
    await expect(
      service.create('alice', request(quote.id, 'another-key')),
    ).rejects.toEqual(errorCode('ORDER_CONFLICT'));
  });
  it('preserves uncertain creation and never retries provider creation', async () => {
    const quote = await getQuote();
    const create = jest
      .spyOn(provider, 'createOrder')
      .mockRejectedValue(new Error('timeout after acceptance'));
    await expect(service.create('alice', request(quote.id))).rejects.toEqual(
      errorCode('RECONCILIATION_REQUIRED'),
    );
    expect((await service.create('alice', request(quote.id))).status).toBe(
      'needs_attention',
    );
    await expect(
      service.create('alice', request(quote.id, 'replacement')),
    ).rejects.toEqual(errorCode('ORDER_CONFLICT'));
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('blocks a new order if its provider was disabled after quoting', async () => {
    const quote = await getQuote();
    settings.FIAT_ENABLED_PROVIDERS = '';
    await expect(service.create('alice', request(quote.id))).rejects.toEqual(
      errorCode('ROUTE_UNAVAILABLE'),
    );
    expect(store.orders.size).toBe(0);
  });
  it('requires funding before completion and distinguishes a funded failure from a return', async () => {
    const order = await service.create('alice', request((await getQuote()).id));
    await expect(event(order.id, 'complete')).rejects.toEqual(
      errorCode('ORDER_CONFLICT'),
    );
    expect((await event(order.id, 'payment_received')).status).toBe(
      'processing',
    );
    expect((await event(order.id, 'fail')).status).toBe('return_pending');
    expect((await event(order.id, 'return')).status).toBe('returned');
    await expect(
      event(order.id, 'complete', 'retry-completion'),
    ).rejects.toEqual(errorCode('ORDER_CONFLICT'));
  });
  it('deduplicates concurrent events and rejects changed event payloads', async () => {
    const order = await service.create('alice', request((await getQuote()).id));
    await event(order.id, 'payment_received');
    const results = await Promise.all([
      event(order.id, 'complete'),
      event(order.id, 'complete'),
    ]);
    expect(results.map((r) => r.status)).toEqual(['completed', 'completed']);
    await expect(event(order.id, 'fail', 'complete')).rejects.toEqual(
      errorCode('IDEMPOTENCY_CONFLICT'),
    );
    expect((await service.order('alice', order.id)).status).toBe('completed');
  });
  it('flags late funding of an expired order for review', async () => {
    const order = await service.create('alice', request((await getQuote()).id));
    expect((await event(order.id, 'expire')).status).toBe('expired');
    expect((await event(order.id, 'payment_received')).status).toBe(
      'needs_attention',
    );
  });
  it('uses exact integer amounts in both simulated directions without bank instructions', async () => {
    const receive = await getQuote();
    expect(receive.credit).toEqual({
      currency: 'USDC',
      decimals: 6,
      amountMinor: '6666666',
    });
    const send = await service.quote('alice', {
      routeId: 'simulator:send',
      amountMinor: '10000001',
    });
    expect(send.credit).toEqual({
      currency: 'NGN',
      decimals: 2,
      amountMinor: '1500000',
    });
    const order = await service.create('alice', request(send.id));
    expect(order.simulation).toBe(true);
    expect(order.instructions.kind).toBe('simulation');
    expect(order.instructions.accountNumber).toBeUndefined();
  });
});

describe('fiat decimal boundaries', () => {
  it('round-trips large values without binary floating-point loss', () => {
    const value = '9007199254740993.123456';
    expect(decimalToMinor(value, 6)).toBe('9007199254740993123456');
    expect(minorToDecimal('9007199254740993123456', 6)).toBe(value);
    expect(minorToDecimal('1', 2)).toBe('0.01');
    expect(minorToDecimal('500', 0)).toBe('500');
  });
  it('rejects precision loss and malformed monetary values', () => {
    for (const value of ['1.001', '-1', '1e3', 'NaN'])
      expect(() => decimalToMinor(value, 2)).toThrow();
    expect(decimalToMinor('1.2300', 2)).toBe('123');
  });
});

describe('FiatService real ramp orders', () => {
  const VAULT = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T';
  class RampStore extends MemoryStore {
    async vault(): Promise<string | null> {
      return VAULT;
    }
  }
  const route = {
    id: 'paj:ngn-usdc',
    provider: 'paj',
    direction: 'receive' as const,
    environment: 'production' as const,
    sourceCurrency: 'NGN' as const,
    destinationCurrency: 'USDC' as const,
    network: 'solana' as const,
    quoteAvailable: true,
    orderAvailable: true,
    accountKinds: ['temporary' as const],
    holdsFiat: false,
    thirdPartyPayments: 'unknown' as const,
  };
  let reported: { status: FiatOrder['status'] } = {
    status: 'awaiting_payment',
  };
  const ramp = {
    name: 'paj',
    routes: async () => [route],
    quote: async (_r: unknown, amountMinor: string) => ({
      reference: 'r',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      debit: { currency: 'NGN' as const, amountMinor, decimals: 2 as const },
      credit: {
        currency: 'USDC' as const,
        amountMinor: '1000000',
        decimals: 6 as const,
      },
      fees: [],
      fields: [],
      paymentStep: 'manual_transfer' as const,
    }),
    createOrder: jest.fn(async (input: { idempotencyKey: string }) => ({
      reference: `ref-${input.idempotencyKey}`,
      status: 'awaiting_payment' as const,
      instructions: {
        kind: 'bank_transfer' as const,
        message: 'pay',
        accountNumber: '9912345678',
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      },
    })),
    getOrder: jest.fn(async (reference: string) => ({
      reference,
      status: reported.status,
    })),
  };
  let customer: string | null;
  let service: FiatService;
  beforeEach(() => {
    customer = null;
    reported = { status: 'awaiting_payment' };
    ramp.createOrder.mockClear();
    const settings: Record<string, string> = {
      NODE_ENV: 'test',
      FIAT_ENABLED_PROVIDERS: 'paj',
      FIAT_WEBHOOK_BASE_URL: 'https://api.example/',
      FIAT_WEBHOOK_TOKEN_SECRET: 'hook-secret',
    };
    const config = { get: (key: string) => settings[key] } as ConfigService;
    service = new FiatService(
      new FiatProviderRegistry([ramp], config),
      new RampStore(),
      {
        verifiedExternalUserId: async () => customer,
      } as unknown as FiatVerificationService,
      config,
    );
  });
  const quote = (naira: number) =>
    service.quote('ada', {
      routeId: 'paj:ngn-usdc',
      amountMinor: String(naira * 100),
    });
  const create = (quoteId: string, key: string) =>
    service.create('ada', { quoteId, idempotencyKey: key, fields: {} });

  it('lets an unverified Consumer move ₦50,000 and asks for BVN above it', async () => {
    const ok = await quote(50_000);
    expect(ok.verification?.verificationRequired).toBe(false);
    const order = await create(ok.id, 'key-000001');
    expect(order.status).toBe('awaiting_payment');
    expect(ramp.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ destinationAddress: VAULT }),
    );
    const hook = ramp.createOrder.mock.calls[0][0] as { webhookUrl?: string };
    expect(hook.webhookUrl).toMatch(
      new RegExp(
        `^https://api\\.example/webhooks/fiat/paj/orders/${order.id}/[0-9a-f]{40}$`,
      ),
    );
    expect(ramp.createOrder.mock.calls[0][0]).not.toHaveProperty(
      'externalUserId',
    );

    const next = await quote(1);
    expect(next.verification?.verificationRequired).toBe(true);
    await expect(create(next.id, 'key-000002')).rejects.toEqual(
      errorCode('VERIFICATION_REQUIRED'),
    );
    expect(ramp.createOrder).toHaveBeenCalledTimes(1);
  });

  it('reports the add and send allowances apart', async () => {
    const added = await quote(50_000);
    await create(added.id, 'key-000004');
    expect(await service.limits('ada')).toMatchObject({
      verified: false,
      limitMinor: '5000000',
      unverifiedLimitMinor: '5000000',
      verifiedLimitMinor: '500000000',
      used: { receive: '5000000', send: '0' },
    });
  });

  it('names the verified Consumer to the provider and lifts the limit', async () => {
    customer = 'prydd_abc';
    const big = await quote(400_000);
    expect(big.verification?.verificationRequired).toBe(false);
    await create(big.id, 'key-000003');
    expect(ramp.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ externalUserId: 'prydd_abc' }),
    );
  });

  it('caps a verified Consumer at ₦5,000,000 in 24 hours', async () => {
    customer = 'prydd_abc';
    expect(await service.limits('ada')).toMatchObject({
      verified: true,
      limitMinor: '500000000',
    });
    const most = await quote(4_000_000);
    await create(most.id, 'key-000005');
    const over = await quote(1_000_001);
    expect(over.verification).toMatchObject({
      limitReached: true,
      verificationRequired: false,
    });
    await expect(create(over.id, 'key-000006')).rejects.toEqual(
      errorCode('LIMIT_REACHED'),
    );
    expect(ramp.createOrder).toHaveBeenCalledTimes(1);
  });

  it('does not send an unverified Consumer to verify for more than verifying allows', async () => {
    const huge = await quote(5_000_001);
    expect(huge.verification).toMatchObject({
      limitReached: true,
      verificationRequired: false,
    });
    await expect(create(huge.id, 'key-000007')).rejects.toEqual(
      errorCode('LIMIT_REACHED'),
    );
  });

  it('records what the provider reports, and a refusal leaves nothing to review', async () => {
    const q = await quote(10_000);
    const order = await create(q.id, 'key-000004');
    reported = { status: 'completed' };
    const updated = await service.refreshFromProvider('paj', `ref-${order.id}`);
    expect(updated?.status).toBe('completed');

    ramp.createOrder.mockRejectedValueOnce(
      new FiatError('PROVIDER_REFUSED', 'no', 422),
    );
    const refused = await quote(1_000);
    await expect(create(refused.id, 'key-000005')).rejects.toEqual(
      errorCode('PROVIDER_REFUSED'),
    );
    const { orders } = await service.list('ada');
    expect(orders.find((o) => o.quote.id === refused.id)?.status).toBe(
      'failed',
    );
  });

  it('reports a deposit created and completed once each, in naira ranges', async () => {
    const config = {
      get: (key: string) =>
        ({ NODE_ENV: 'test', FIAT_ENABLED_PROVIDERS: 'paj' })[key],
    } as unknown as ConfigService;
    const analytics = { capture: jest.fn<void, [string, unknown, unknown]>() };
    const reporting = new FiatService(
      new FiatProviderRegistry([ramp], config),
      new RampStore(),
      {
        verifiedExternalUserId: async () => null,
      } as unknown as FiatVerificationService,
      config,
      undefined,
      analytics as unknown as ServerAnalytics,
    );
    const q = await reporting.quote('ada', {
      routeId: 'paj:ngn-usdc',
      amountMinor: String(12_345 * 100),
    });
    const order = await reporting.create('ada', {
      quoteId: q.id,
      idempotencyKey: 'key-analytics',
      fields: {},
    });
    reported = { status: 'completed' };
    await reporting.refreshFromProvider('paj', `ref-${order.id}`);
    await reporting.refreshFromProvider('paj', `ref-${order.id}`);

    const events = analytics.capture.mock.calls.map((call) => call[0]);
    expect(events).toEqual([
      'server_fiat_order_created',
      'server_fiat_order_completed',
    ]);
    expect(analytics.capture).toHaveBeenLastCalledWith(
      'server_fiat_order_completed',
      { consumerId: 'ada' },
      {
        provider: 'paj',
        amount_bucket: '10k-50k',
        currency: 'NGN',
        status: 'completed',
      },
    );
    expect(JSON.stringify(analytics.capture.mock.calls)).not.toMatch(
      /12345|1234500/,
    );
  });

  it('acts on a PAJ callback only with its own order token', async () => {
    const q = await quote(10_000);
    const order = await create(q.id, 'key-000006');
    const url = (
      ramp.createOrder.mock.calls.at(-1)![0] as unknown as {
        webhookUrl: string;
      }
    ).webhookUrl;
    const token = url.split('/').at(-1)!;

    reported = { status: 'completed' };
    await expect(
      service.refreshFromOrderHook(order.id, '0'.repeat(40)),
    ).resolves.toBe('rejected');
    await expect(
      service.refreshFromOrderHook('someone-elses-order', token),
    ).resolves.toBe('rejected');
    const { orders: before } = await service.list('ada');
    expect(before.find((o) => o.id === order.id)?.status).toBe(
      'awaiting_payment',
    );

    const updated = await service.refreshFromOrderHook(order.id, token);
    expect(updated).not.toBe('rejected');
    expect((updated as FiatOrder).status).toBe('completed');
  });
});

describe('FiatService buying a Swap token with naira', () => {
  const VAULT = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T';
  const USDT: FiatReceiveToken = {
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    symbol: 'USDT',
    decimals: 6,
  };
  const UNLISTED = '11111111111111111111111111111111';
  class RampStore extends MemoryStore {
    async vault(): Promise<string | null> {
      return VAULT;
    }
  }
  const route: FiatRoute = {
    id: 'paj:ngn-usdc',
    provider: 'paj',
    direction: 'receive',
    environment: 'production',
    sourceCurrency: 'NGN',
    destinationCurrency: 'USDC',
    network: 'solana',
    quoteAvailable: true,
    orderAvailable: true,
    accountKinds: ['temporary'],
    holdsFiat: false,
    thirdPartyPayments: 'unknown',
    receiveAnyToken: true,
  };
  const usdc = {
    currency: 'USDC' as const,
    amountMinor: '1000000',
    decimals: 6 as const,
  };
  const ramp = {
    name: 'paj',
    routes: async () => [route],
    quote: jest.fn(
      async (
        _r: unknown,
        amountMinor: string,
        _side?: unknown,
        receive?: FiatReceiveToken,
      ) => ({
        reference: 'r',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        debit: { currency: 'NGN' as const, amountMinor, decimals: 2 as const },
        ...(receive
          ? {
              credit: {
                currency: receive.symbol,
                amountMinor: '999000',
                decimals: receive.decimals,
                mint: receive.mint,
                estimated: true as const,
              },
              usdcEquivalent: usdc,
            }
          : { credit: usdc }),
        fees: [],
        fields: [],
        paymentStep: 'manual_transfer' as const,
      }),
    ),
    createOrder: jest.fn(async (input: { idempotencyKey: string }) => ({
      reference: `ref-${input.idempotencyKey}`,
      status: 'awaiting_payment' as const,
      instructions: {
        kind: 'bank_transfer' as const,
        message: 'pay',
        accountNumber: '9912345678',
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      },
    })),
    getOrder: jest.fn(async () => null),
  };
  const resolve = jest.fn(async (mint: string) => {
    if (mint === USDT.mint) return USDT;
    throw new FiatError('RECEIVE_TOKEN_UNSUPPORTED', 'no');
  });
  let settings: Record<string, string>;
  let service: FiatService;
  const make = (simulator = false) => {
    const config = { get: (key: string) => settings[key] } as ConfigService;
    return new FiatService(
      new FiatProviderRegistry(
        simulator ? [new SimulatorFiatProvider()] : [ramp],
        config,
      ),
      new RampStore(),
      {
        verifiedExternalUserId: async () => null,
      } as unknown as FiatVerificationService,
      config,
      { resolve } as unknown as FiatReceiveTokens,
    );
  };
  beforeEach(() => {
    ramp.quote.mockClear();
    ramp.createOrder.mockClear();
    resolve.mockClear();
    settings = { NODE_ENV: 'test', FIAT_ENABLED_PROVIDERS: 'paj,simulator' };
    service = make();
  });
  const quote = (receiveMint?: string) =>
    service.quote('ada', {
      routeId: 'paj:ngn-usdc',
      amountMinor: '1000000',
      ...(receiveMint ? { receiveMint } : {}),
    });

  it('stores the token, its decimals and mint as an estimated credit', async () => {
    const quoted = await quote(USDT.mint);
    expect(ramp.quote).toHaveBeenCalledWith(route, '1000000', 'debit', USDT);
    expect(quoted.credit).toEqual({
      currency: 'USDT',
      amountMinor: '999000',
      decimals: 6,
      mint: USDT.mint,
      estimated: true,
    });
    expect(quoted.usdcEquivalent).toEqual(usdc);
    const order = await service.create('ada', {
      quoteId: quoted.id,
      idempotencyKey: 'key-usdt-1',
      fields: {},
    });
    expect(order.quote.credit).toMatchObject({ currency: 'USDT' });
    const [input] = ramp.createOrder.mock.calls[0] as unknown as [
      { quote: FiatQuote },
    ];
    expect(input.quote.credit).toMatchObject({ mint: USDT.mint });
  });

  it('quotes USDC exactly as before when no token, or USDC itself, is named', async () => {
    for (const mint of [undefined, SOLANA_USDC_MINT]) {
      ramp.quote.mockClear();
      const quoted = await quote(mint);
      expect(ramp.quote).toHaveBeenCalledWith(route, '1000000', 'debit');
      expect(quoted.credit).toEqual(usdc);
      expect(quoted).not.toHaveProperty('usdcEquivalent');
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses a mint that is not on the Swap list', async () => {
    await expect(quote(UNLISTED)).rejects.toEqual(
      errorCode('RECEIVE_TOKEN_UNSUPPORTED'),
    );
    expect(ramp.quote).not.toHaveBeenCalled();
  });

  it('refuses a token on a route that only delivers USDC', async () => {
    service = make(true);
    await expect(
      service.quote('ada', {
        routeId: 'simulator:receive',
        amountMinor: '1000000',
        receiveMint: USDT.mint,
      }),
    ).rejects.toEqual(errorCode('RECEIVE_TOKEN_UNSUPPORTED'));
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses a token amount fixed on the credit side', async () => {
    await expect(
      service.quote('ada', {
        routeId: 'paj:ngn-usdc',
        amountMinor: '1000000',
        side: 'credit',
        receiveMint: USDT.mint,
      }),
    ).rejects.toEqual(errorCode('UNSUPPORTED_QUOTE'));
  });

  it('rejects a provider credit that is not the token asked for', async () => {
    ramp.quote.mockImplementationOnce(async (_r, amountMinor) => ({
      reference: 'r',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      debit: { currency: 'NGN' as const, amountMinor, decimals: 2 as const },
      credit: usdc,
      fees: [],
      fields: [],
      paymentStep: 'manual_transfer' as const,
    }));
    await expect(quote(USDT.mint)).rejects.toEqual(
      errorCode('INVALID_PROVIDER_QUOTE'),
    );
  });
});

describe('FiatService releasing an unpaid bank send', () => {
  const VAULT = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T';
  class RampStore extends MemoryStore {
    async vault(): Promise<string | null> {
      return VAULT;
    }
  }
  const route: FiatRoute = {
    id: 'paycrest:usdc-ngn',
    provider: 'paycrest',
    direction: 'send',
    environment: 'production',
    sourceCurrency: 'USDC',
    destinationCurrency: 'NGN',
    network: 'solana',
    quoteAvailable: true,
    orderAvailable: true,
    accountKinds: ['temporary'],
    holdsFiat: false,
    thirdPartyPayments: 'unknown',
  };
  const payout = {
    name: 'paycrest',
    routes: async () => [route],
    quote: async (_r: unknown, amountMinor: string) => ({
      reference: 'r',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      debit: { currency: 'USDC' as const, amountMinor, decimals: 6 as const },
      credit: {
        currency: 'NGN' as const,
        amountMinor: String((BigInt(amountMinor) * 1500n) / 10_000n),
        decimals: 2 as const,
      },
      fees: [],
      fields: [],
      paymentStep: 'account_transfer' as const,
    }),
    createOrder: jest.fn(async (input: { idempotencyKey: string }) => ({
      reference: `ref-${input.idempotencyKey}`,
      status: 'awaiting_payment' as const,
      instructions: {
        kind: 'crypto_transfer' as const,
        message: 'send',
        depositAddress: VAULT,
        depositAmount: {
          currency: 'USDC' as const,
          amountMinor: '1',
          decimals: 6 as const,
        },
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      },
    })),
    getOrder: jest.fn(async () => null),
  };
  let service: FiatService;
  beforeEach(() => {
    const settings: Record<string, string> = {
      NODE_ENV: 'test',
      FIAT_ENABLED_PROVIDERS: 'paycrest',
    };
    const config = { get: (key: string) => settings[key] } as ConfigService;
    service = new FiatService(
      new FiatProviderRegistry([payout], config),
      new RampStore(),
      {
        verifiedExternalUserId: async () => null,
      } as unknown as FiatVerificationService,
      config,
    );
  });
  // ₦30,000 at ₦1,500 per dollar.
  const open = async (key: string) => {
    const q = await service.quote('ada', {
      routeId: route.id,
      amountMinor: '20000000',
    });
    return service.create('ada', {
      quoteId: q.id,
      idempotencyKey: key,
      fields: {},
    });
  };

  it('stops a replaced order counting against the 24-hour limit', async () => {
    const first = await open('key-100001');
    expect((await service.limits('ada')).used.send).toBe('3000000');
    const released = await service.release('ada', first.id);
    expect(released.status).toBe('expired');
    expect((await service.limits('ada')).used.send).toBe('0');
    await open('key-100002');
    expect((await service.limits('ada')).used.send).toBe('3000000');
  });

  it('releases only the caller’s own unpaid order', async () => {
    const order = await open('key-100003');
    await expect(service.release('bob', order.id)).rejects.toEqual(
      errorCode('ORDER_NOT_FOUND'),
    );
    await service.release('ada', order.id);
    await expect(service.release('ada', order.id)).rejects.toEqual(
      errorCode('ORDER_CONFLICT'),
    );
  });
});
