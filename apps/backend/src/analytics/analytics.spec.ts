import {
  AnalyticsEventPublisher,
  mapPlatformEvent,
} from './analytics-event-publisher';
import { createPostHogLogger } from './posthog-logger';
import {
  bucketAmount,
  bucketNgnMinor,
  bucketUsdcRaw,
  reasonCode,
  redactLogLine,
} from './redact';
import type { ConfigService } from '@nestjs/config';
import { ServerAnalytics } from './server-analytics.service';

const SIGNATURE =
  '5VfYmGC6bSPb4Qxk3BzR7xYH2nM8kZpL1qWcTeuA9dJsN4rFvXy6oHgE3iKtUwbLmQ';

describe('mapPlatformEvent', () => {
  it('keeps ids and a bucket, and drops signatures and exact amounts', () => {
    const mapped = mapPlatformEvent({
      topic: 'payment.succeeded',
      key: 'intent-1',
      payload: {
        intentId: 'intent-1',
        paymentId: 'pay-1',
        merchantId: 'm-1',
        consumerId: 'c-1',
        usdcSettlementRaw: '25000000',
        signature: SIGNATURE,
        providerTxRef: 'PAJ-123',
      },
    });
    expect(mapped).toEqual({
      event: 'server_payment_succeeded',
      subject: { anonymous: 'intent:intent-1' },
      props: {
        merchant_id: 'm-1',
        consumer_id: 'c-1',
        intent_id: 'intent-1',
        payment_id: 'pay-1',
        amount_bucket: '10-50',
        rail: 'usdc',
        mode: 'live',
      },
    });
    expect(JSON.stringify(mapped)).not.toContain(SIGNATURE);
    expect(JSON.stringify(mapped)).not.toContain('25000000');
  });

  it('marks sandbox checkouts as test so live counts can leave them out', () => {
    for (const topic of [
      'payment.created',
      'payment.authorized',
      'payment.succeeded',
    ] as const) {
      const mapped = mapPlatformEvent({
        topic,
        key: 'intent-2',
        payload: { intentId: 'intent-2', merchantId: 'm-1', simulated: true },
      });
      expect(mapped?.props.mode).toBe('test');
    }
  });

  it('keeps one subject across a payment as its actors change', () => {
    const subjects = (
      [
        ['payment.created', { intentId: 'i-9', merchantId: 'm-1' }],
        [
          'payment.authorized',
          { intentId: 'i-9', merchantId: 'm-1', consumerId: 'c-1' },
        ],
        [
          'payment.succeeded',
          { intentId: 'i-9', merchantId: 'm-1', consumerId: 'c-1' },
        ],
        ['payment.failed', { intentId: 'i-9', reason: 'x' }],
      ] as const
    ).map(
      ([topic, payload]) =>
        mapPlatformEvent({ topic, key: 'i-9', payload: { ...payload } })
          ?.subject,
    );
    expect(new Set(subjects.map((s) => JSON.stringify(s)))).toEqual(
      new Set([JSON.stringify({ anonymous: 'intent:i-9' })]),
    );
  });

  it('attributes merchant-only events to the merchant', () => {
    expect(
      mapPlatformEvent({
        topic: 'payout.completed',
        key: 'o-1',
        payload: {
          merchantId: 'm-1',
          paymentId: 'p',
          ngnSettledMinor: '2000000',
        },
      }),
    ).toMatchObject({
      subject: { merchantId: 'm-1' },
      props: { amount_bucket: '10k-50k', currency: 'NGN' },
    });
  });

  it('keeps events with only an intent id personless', () => {
    expect(
      mapPlatformEvent({
        topic: 'payment.expired',
        key: 'i-9',
        payload: { intentId: 'i-9' },
      })?.subject,
    ).toEqual({ anonymous: 'intent:i-9' });
  });

  it('ignores unknown topics', () => {
    expect(
      mapPlatformEvent({ topic: 'something.else', key: 'k', payload: {} }),
    ).toBeNull();
  });
});

describe('AnalyticsEventPublisher', () => {
  const analytics = (enabled: boolean) =>
    ({ enabled, capture: jest.fn() }) as unknown as ServerAnalytics & {
      capture: jest.Mock;
    };

  it('publishes first, then captures', async () => {
    const inner = { publish: jest.fn().mockResolvedValue(undefined) };
    const a = analytics(true);
    const publisher = new AnalyticsEventPublisher(inner, a);
    const event = {
      topic: 'payment.expired',
      key: 'i',
      payload: { intentId: 'i' },
    };
    await publisher.publish(event);
    expect(inner.publish).toHaveBeenCalledWith(event);
    expect(a.capture).toHaveBeenCalledWith(
      'server_payment_expired',
      { anonymous: 'intent:i' },
      { intent_id: 'i', merchant_id: undefined },
    );
  });

  it('does not capture when the publish fails', async () => {
    const inner = { publish: jest.fn().mockRejectedValue(new Error('down')) };
    const a = analytics(true);
    await expect(
      new AnalyticsEventPublisher(inner, a).publish({
        topic: 'payment.expired',
        key: 'i',
        payload: {},
      }),
    ).rejects.toThrow('down');
    expect(a.capture).not.toHaveBeenCalled();
  });

  it('forwards lifecycle hooks so a Kafka producer still connects', async () => {
    const inner = {
      publish: jest.fn(),
      onModuleInit: jest.fn(),
      onApplicationShutdown: jest.fn(),
    };
    const publisher = new AnalyticsEventPublisher(inner, analytics(false));
    await publisher.onModuleInit();
    await publisher.onApplicationShutdown('SIGTERM');
    expect(inner.onModuleInit).toHaveBeenCalled();
    expect(inner.onApplicationShutdown).toHaveBeenCalledWith('SIGTERM');
  });
});

describe('redact', () => {
  // Same expectations as packages/analytics' spec: the ladders must agree.
  it('uses the same ladders as the apps', () => {
    expect(bucketAmount(0)).toBe('0');
    expect(bucketAmount(0.5)).toBe('<1');
    expect(bucketAmount(25)).toBe('10-50');
    expect(bucketAmount(2_500)).toBe('1k-5k');
    expect(bucketAmount(50_000)).toBe('10k+');
    expect(bucketAmount(20_000, 'NGN')).toBe('10k-50k');
    expect(bucketAmount(-1)).toBeUndefined();
  });

  it('converts base units before bucketing', () => {
    expect(bucketUsdcRaw('1500000')).toBe('1-10');
    expect(bucketNgnMinor(2_000_000n)).toBe('10k-50k');
    expect(bucketUsdcRaw(null)).toBeUndefined();
  });

  it('masks personal data in log lines and keeps on-chain ids', () => {
    const line = redactLogLine(
      `user ada@example.com bvn=22212345678 acct 0123456789 Authorization: Bearer abc.def token=xyz sig=${SIGNATURE} jwt eyJhbGc.eyJzdWIi.sig`,
    );
    expect(line).not.toMatch(
      /ada@example\.com|22212345678|0123456789|abc\.def|xyz|eyJhbGc/,
    );
    expect(line).toContain(SIGNATURE);
  });

  it('masks the token on a PAJ order callback path', () => {
    const token = 'a'.repeat(40);
    const line = redactLogLine(
      `POST /webhooks/fiat/paj/orders/ord_123/${token}?x=1 200`,
    );
    expect(line).toBe(
      'POST /webhooks/fiat/paj/orders/ord_123/[redacted]?x=1 200',
    );
  });

  it('turns errors into short codes', () => {
    expect(reasonCode('OFFRAMP_TIMEOUT')).toBe('offramp_timeout');
    expect(reasonCode('insufficient funds for rent')).toBe('insufficient');
    expect(reasonCode({ status: 502 })).toBe('http_502');
    expect(reasonCode(SIGNATURE)).toBe('error');
    expect(reasonCode(undefined)).toBe('unknown');
  });
});

describe('createPostHogLogger', () => {
  it('stays off without a key or when the level is off', () => {
    expect(createPostHogLogger({})).toBeNull();
    expect(
      createPostHogLogger({ POSTHOG_KEY: 'phc_x', POSTHOG_LOGS_LEVEL: 'off' }),
    ).toBeNull();
  });

  it('ships only lines at or above the level, redacted', () => {
    const logger = createPostHogLogger({
      POSTHOG_KEY: 'phc_x',
      POSTHOG_LOGS_LEVEL: 'warn',
    });
    expect(logger).not.toBeNull();
    const emit = jest.fn();
    (logger as unknown as { otel: { emit: jest.Mock } }).otel = { emit };
    logger!.setLogLevels([]);
    logger!.log('info line', 'Ctx');
    logger!.warn('mail to ada@example.com bounced', 'MailService');
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        severityText: 'WARN',
        body: 'mail to [email] bounced',
        attributes: { 'log.context': 'MailService' },
      }),
    );
  });

  it('keeps console-mailed sign-in codes on the machine', () => {
    const logger = createPostHogLogger({
      POSTHOG_KEY: 'phc_x',
      POSTHOG_LOGS_LEVEL: 'warn',
    });
    const emit = jest.fn();
    (logger as unknown as { otel: { emit: jest.Mock } }).otel = { emit };
    logger!.setLogLevels([]);
    logger!.warn(
      'mail.console to=ada@example.com subject="Your PRYDD Verification code: 482913"\nCode: 482913',
      'ConsoleMailer',
    );
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('ServerAnalytics', () => {
  it('tags every event as the backend app and drops unset props', async () => {
    const config = {
      get: (key: string) => (key === 'POSTHOG_KEY' ? 'phc_test' : undefined),
    } as unknown as ConfigService;
    const analytics = new ServerAnalytics(config);
    const capture = jest.fn();
    (analytics as unknown as { client: { capture: jest.Mock } }).client = {
      capture,
      shutdown: jest.fn().mockResolvedValue(undefined),
    } as never;
    analytics.capture(
      'server_transfer_confirmed',
      { consumerId: 'c-1' },
      { token: 'USDC', reason: undefined },
    );
    expect(capture).toHaveBeenCalledWith({
      distinctId: 'c-1',
      event: 'server_transfer_confirmed',
      properties: { token: 'USDC', app: 'backend', source: 'server' },
    });
    await analytics.onApplicationShutdown();
  });
});
