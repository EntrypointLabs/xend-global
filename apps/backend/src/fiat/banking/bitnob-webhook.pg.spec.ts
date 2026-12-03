import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import request from 'supertest';
import { DbService } from '../../db/db.service';
import { BankingRegistry } from './banking.registry';
import { BankNotificationInbox } from './notification-inbox';
import { BitnobDepositsService } from './bitnob-deposits.service';
import { BitnobWebhookController } from './bitnob-webhook.controller';

const describePg = process.env.FIAT_PG_TEST_DATABASE_URL
  ? describe
  : describe.skip;
describePg('Bitnob notification HTTP + PostgreSQL', () => {
  const namespace = `bitnob_hooks_${randomBytes(6).toString('hex')}`;
  const secret = 'test-only-webhook-secret';
  let admin: Pool, pool: Pool, app: INestApplication;
  const config: Record<string, string> = {};
  let ready = true;
  const drain = jest.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    admin = new Pool({
      connectionString: process.env.FIAT_PG_TEST_DATABASE_URL,
    });
    await admin.query(`CREATE SCHEMA "${namespace}"`);
    pool = new Pool({
      connectionString: process.env.FIAT_PG_TEST_DATABASE_URL,
      options: `-c search_path=${namespace}`,
    });
    await pool.query(
      readFileSync('drizzle/0063_bank_notifications.sql', 'utf8'),
    );
    const module = await Test.createTestingModule({
      controllers: [BitnobWebhookController],
      providers: [
        BankNotificationInbox,
        { provide: DbService, useValue: { client: drizzle(pool) } },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => config[key] },
        },
        {
          provide: BankingRegistry,
          useValue: { accountProvisioningReady: () => ready },
        },
        { provide: BitnobDepositsService, useValue: { drain } },
      ],
    }).compile();
    // The signature is over the bytes received, as the real server keeps them.
    app = module.createNestApplication({ rawBody: true });
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await admin.end();
    }
  });
  beforeEach(async () => {
    Object.assign(config, {
      NODE_ENV: 'test',
      BITNOB_SANDBOX_CLIENT_ID: 'owned-client',
      BITNOB_SANDBOX_WEBHOOK_SECRET: secret,
    });
    ready = true;
    drain.mockClear();
    await pool.query('DELETE FROM fiat_bank_notifications');
  });

  const deposit = (eventId = 'event-1', amount = '5000000') =>
    JSON.stringify({
      event: 'virtual_account.deposit.success',
      event_id: eventId,
      data: {
        amount,
        currency: 'NGN',
        transaction_id: 'tx-1',
        ledger_transaction_id: 'tx-1',
        provider_transaction_id: 'bank-1',
        reference: 'DEP_1',
        virtual_account_id: 'va-1',
      },
    });
  const sign = (body: string, key = secret) =>
    createHmac('sha512', key).update(body).digest('hex');
  const post = (body: string, signature: string | null = sign(body)) => {
    const sending = request(app.getHttpServer() as Server)
      .post('/webhooks/bitnob')
      .set('Content-Type', 'application/json');
    return (
      signature === null
        ? sending
        : sending.set('x-bitnob-signature', signature)
    ).send(body);
  };
  const rows = async () =>
    (
      await pool.query(
        'SELECT * FROM fiat_bank_notifications ORDER BY received_at',
      )
    ).rows as Record<string, unknown>[];

  it('files a signed deposit and starts its reconciliation', async () => {
    const response = await post(deposit()).expect(200);
    expect(response.body).toEqual({ accepted: true, duplicate: false });
    expect(drain).toHaveBeenCalledTimes(1);
    const [row] = await rows();
    expect(row).toMatchObject({
      provider: 'bitnob',
      environment: 'sandbox',
      merchant_id: 'owned-client',
      event_id: 'event-1',
      transaction_id: 'tx-1',
      status: 'received',
      notification: {
        eventType: 'deposit',
        requestId: 'event-1',
        merchantId: 'owned-client',
        transactionId: 'tx-1',
        reference: 'DEP_1',
        virtualAccountId: 'va-1',
        amountMinor: '5000000',
        outcome: null,
        signature: null,
      },
    });
  });

  it('files a redelivery once', async () => {
    await post(deposit()).expect(200);
    const again = await post(deposit()).expect(200);
    expect(again.body).toEqual({ accepted: true, duplicate: true });
    expect(await rows()).toHaveLength(1);
  });

  it('refuses a known event id that arrives saying something else', async () => {
    await post(deposit()).expect(200);
    await post(deposit('event-1', '9000000')).expect(409);
    expect((await rows())[0].notification).toMatchObject({
      amountMinor: '5000000',
    });
  });

  it('files trade and transfer outcomes under our own reference', async () => {
    await post(
      JSON.stringify({
        event: 'trade.completed',
        event_id: 'event-2',
        data: { reference: 'conv-1', outputAmount: 225000 },
      }),
    ).expect(200);
    await post(
      JSON.stringify({
        event: 'transfer.success',
        event_id: 'event-3',
        data: {
          reference: 'wd-1',
          hash: 'solana-signature',
          amount: '31971068',
        },
      }),
    ).expect(200);
    expect(
      (await rows()).map((row) => [row.transaction_id, row.notification]),
    ).toEqual([
      [
        'conv-1',
        expect.objectContaining({
          eventType: 'conversion',
          outcome: 'succeeded',
          amountMinor: null,
        }),
      ],
      [
        'wd-1',
        expect.objectContaining({
          eventType: 'withdrawal',
          outcome: 'succeeded',
          signature: 'solana-signature',
        }),
      ],
    ]);
    expect(drain).not.toHaveBeenCalled();
  });

  it('answers 401 so Bitnob retries a delivery whose signature fails', async () => {
    await post(deposit(), null).expect(401);
    await post(deposit(), sign(deposit(), 'client-secret')).expect(401);
    await post(deposit('event-1', '9000000'), sign(deposit())).expect(401);
    expect(await rows()).toEqual([]);
    expect(drain).not.toHaveBeenCalled();
  });

  it('acknowledges events it has no use for without filing them', async () => {
    const body = JSON.stringify({
      event: 'card.created',
      event_id: 'event-4',
      data: {},
    });
    expect((await post(body).expect(200)).body).toEqual({
      accepted: true,
      ignored: true,
    });
    expect(await rows()).toEqual([]);
  });

  it('drops a signed delivery it cannot read', async () => {
    const body = JSON.stringify({ event: 'trade.completed', data: {} });
    await post(body).expect(400);
    expect(await rows()).toEqual([]);
  });

  it('stays closed in production and until Bitnob is configured', async () => {
    config.NODE_ENV = 'production';
    await post(deposit()).expect(503);
    config.NODE_ENV = 'test';
    config.BITNOB_SANDBOX_WEBHOOK_SECRET = '';
    await post(deposit()).expect(503);
    config.BITNOB_SANDBOX_WEBHOOK_SECRET = secret;
    ready = false;
    await post(deposit()).expect(503);
    expect(await rows()).toEqual([]);
  });
});
