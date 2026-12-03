/** Real HTTP + PostgreSQL; Bitnob is a test double, not proof of its sandbox. */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { DbService } from '../../db/db.service';
import { ConsumerAuthGuard } from '../../auth/consumer-auth.guard';
import { BankingRegistry } from './banking.registry';
import { BitnobError, type BitnobDeposit } from './bitnob.adapter';
import { BitnobDepositsService } from './bitnob-deposits.service';
import { BitnobWebhookController } from './bitnob-webhook.controller';
import { NairaLedgerController } from './naira-ledger.controller';
import { NairaLedgerService } from './naira-ledger.service';
import { BankNotificationInbox } from './notification-inbox';

const describePg = process.env.FIAT_PG_TEST_DATABASE_URL
  ? describe
  : describe.skip;
describePg('naira kept with Bitnob, HTTP + PostgreSQL', () => {
  const namespace = `naira_ledger_${randomBytes(6).toString('hex')}`;
  const secret = 'test-only-webhook-secret';
  let admin: Pool, pool: Pool, app: INestApplication;
  let deposits: BitnobDepositsService;
  const config: Record<string, string> = {};
  const findDeposit = jest.fn<
    Promise<BitnobDeposit | null>,
    [string, string]
  >();
  const recentDeposits = jest.fn<Promise<BitnobDeposit[]>, [string]>();
  const registry = {
    accountProvisioningReady: () => true,
    bitnob: () => ({ findDeposit, recentDeposits }),
  };
  // Catching up is limited per Consumer by the clock, so each test starts a
  // minute after the last and can step time forward itself.
  let clock = Date.parse('2026-11-27T10:00:00Z');
  let now: jest.SpyInstance<number, []>;
  const settled = (
    transactionId: string,
    amountMinor: string,
    virtualAccountId = 'va-alice',
  ): BitnobDeposit => ({
    transactionId,
    virtualAccountId,
    amountMinor,
    currency: 'NGN',
    status: 'succeeded',
    reference: `DEP_${transactionId}`,
    createdAt: '2026-11-27T09:59:00Z',
  });

  beforeAll(async () => {
    admin = new Pool({
      connectionString: process.env.FIAT_PG_TEST_DATABASE_URL,
    });
    await admin.query(`CREATE SCHEMA "${namespace}"`);
    pool = new Pool({
      connectionString: process.env.FIAT_PG_TEST_DATABASE_URL,
      options: `-c search_path=${namespace}`,
      max: 8,
    });
    const here = (file: string) =>
      readFileSync(file, 'utf8').replaceAll('"public".', `"${namespace}".`);
    await pool.query('CREATE TABLE users (id text PRIMARY KEY)');
    await pool.query(here('drizzle/0060_bank_accounts.sql'));
    await pool.query(here('drizzle/0061_bank_account_uniqueness.sql'));
    await pool.query(here('drizzle/0063_bank_notifications.sql'));
    await pool.query(here('drizzle/0064_bank_notification_requery.sql'));
    await pool.query(here('src/fiat/banking/naira-ledger.schema.sql'));
    await pool.query("INSERT INTO users (id) VALUES ('alice'), ('bob')");
    const module = await Test.createTestingModule({
      controllers: [BitnobWebhookController, NairaLedgerController],
      providers: [
        BankNotificationInbox,
        NairaLedgerService,
        BitnobDepositsService,
        { provide: DbService, useValue: { client: drizzle(pool) } },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => config[key] },
        },
        { provide: BankingRegistry, useValue: registry },
      ],
    })
      .overrideGuard(ConsumerAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest<{
            headers: Record<string, string>;
            user: { userId: string };
          }>();
          req.user = { userId: req.headers['x-test-consumer'] ?? 'alice' };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ rawBody: true });
    await app.init();
    deposits = app.get(BitnobDepositsService);
    now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  }, 20000);
  afterAll(async () => {
    now?.mockRestore();
    await app?.close();
    await pool?.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await admin.end();
    }
  });
  beforeEach(async () => {
    // A pass the last test's delivery started must not outlive its data.
    await deposits.drain();
    await deposits.drain();
    clock += 60_000;
    await pool.query('DELETE FROM fiat_naira_ledger');
    await pool.query('DELETE FROM fiat_bank_notifications');
    await pool.query('DELETE FROM fiat_bank_accounts');
    Object.assign(config, {
      NODE_ENV: 'test',
      FIAT_NGN_ACCOUNT_PROVIDER: 'bitnob',
      BITNOB_SANDBOX_CLIENT_ID: 'owned-client',
      BITNOB_SANDBOX_WEBHOOK_SECRET: secret,
    });
    findDeposit
      .mockReset()
      .mockImplementation((account, transaction) =>
        Promise.resolve(settled(transaction, '5000000', account)),
      );
    recentDeposits.mockReset().mockResolvedValue([]);
  });

  async function open(owner: string, providerAccountId: string | null) {
    const reference = `xna${randomBytes(10).toString('hex')}`;
    await pool.query(
      `INSERT INTO fiat_bank_accounts
        (id, owner_id, provider, environment, status, account_reference, account)
       VALUES ($1, $2, 'bitnob', 'sandbox', $3, $4, $5)`,
      [
        randomUUID(),
        owner,
        providerAccountId ? 'active' : 'needs_attention',
        reference,
        providerAccountId && {
          provider: 'bitnob',
          reference,
          accountNumber: randomBytes(5)
            .readUIntBE(0, 5)
            .toString()
            .slice(0, 10)
            .padStart(10, '0'),
          accountName: owner,
          bankName: 'Sandbox Bank',
          currency: 'NGN',
          custody: 'pooled',
          providerAccountId,
        },
      ],
    );
  }
  const http = () => request(app.getHttpServer() as Server);
  function deliver(
    eventId: string,
    transactionId: string,
    amount = '5000000',
    virtualAccountId = 'va-alice',
  ) {
    const body = JSON.stringify({
      event: 'virtual_account.deposit.success',
      event_id: eventId,
      data: {
        amount,
        currency: 'NGN',
        transaction_id: transactionId,
        reference: `DEP_${transactionId}`,
        virtual_account_id: virtualAccountId,
      },
    });
    return http()
      .post('/webhooks/bitnob')
      .set('Content-Type', 'application/json')
      .set(
        'x-bitnob-signature',
        createHmac('sha512', secret).update(body).digest('hex'),
      )
      .send(body)
      .expect(200);
  }
  /** The webhook answers before the deposit is settled; this waits for it. */
  async function settle() {
    await deposits.drain();
    await deposits.drain();
  }
  const ledgerOf = async (owner = 'alice') =>
    (
      await http()
        .get('/fiat/banking/ledger')
        .set('x-test-consumer', owner)
        .expect(200)
    ).body as {
      available: boolean;
      balanceMinor: string | null;
      entries: { amountMinor: string; reference: string; kind: string }[];
    };
  const deliveries = async () =>
    (
      await pool.query(
        'SELECT * FROM fiat_bank_notifications ORDER BY received_at',
      )
    ).rows as {
      status: string;
      query_error: string | null;
      query_attempts: number;
      query_claim: string | null;
      query_result: unknown;
      next_query_at: Date;
      queried_at: Date;
    }[];
  const makeDue = () =>
    pool.query('UPDATE fiat_bank_notifications SET next_query_at = now()');

  it('credits a delivered deposit to the Consumer who owns the account, once', async () => {
    await open('alice', 'va-alice');
    await deliver('event-1', 'tx-1');
    await settle();
    expect(await ledgerOf()).toMatchObject({
      available: true,
      balanceMinor: '5000000',
      entries: [
        { kind: 'deposit', amountMinor: '5000000', reference: 'DEP_tx-1' },
      ],
    });
    expect((await deliveries())[0]).toMatchObject({
      status: 'reconciled',
      query_error: null,
      query_result: { transactionId: 'tx-1', amountMinor: '5000000' },
    });

    await deliver('event-1', 'tx-1');
    await deliver('event-2', 'tx-1');
    await settle();
    expect((await ledgerOf()).balanceMinor).toBe('5000000');
    expect((await deliveries()).map((row) => row.status)).toEqual([
      'reconciled',
      'reconciled',
    ]);
    expect(
      (await pool.query('SELECT count(*)::int AS n FROM fiat_naira_ledger'))
        .rows[0].n,
    ).toBe(1);
  });

  it('adds up separate deposits and keeps each Consumer apart', async () => {
    await open('alice', 'va-alice');
    await open('bob', 'va-bob');
    findDeposit.mockImplementation((account, transaction) =>
      Promise.resolve(
        settled(
          transaction,
          transaction === 'tx-2' ? '250000' : '5000000',
          account,
        ),
      ),
    );
    await deliver('event-1', 'tx-1');
    await deliver('event-2', 'tx-2', '250000');
    await deliver('event-3', 'tx-3', '5000000', 'va-bob');
    await settle();
    expect((await ledgerOf('alice')).balanceMinor).toBe('5250000');
    const bob = await ledgerOf('bob');
    expect(bob.balanceMinor).toBe('5000000');
    expect(bob.entries.map((entry) => entry.reference)).toEqual(['DEP_tx-3']);
  });

  it('credits what Bitnob reports and flags a delivery that claimed otherwise', async () => {
    await open('alice', 'va-alice');
    findDeposit.mockResolvedValue(settled('tx-1', '4000000'));
    await deliver('event-1', 'tx-1', '5000000');
    await settle();
    expect((await ledgerOf()).balanceMinor).toBe('4000000');
    expect((await deliveries())[0]).toMatchObject({
      status: 'needs_attention',
      query_error: 'DELIVERY_AMOUNT_DIFFERS',
    });
  });

  it('waits for a deposit Bitnob does not show yet, then credits it', async () => {
    await open('alice', 'va-alice');
    findDeposit.mockResolvedValueOnce(null);
    await deliver('event-1', 'tx-1');
    await settle();
    expect((await ledgerOf()).balanceMinor).toBe('0');
    const [waiting] = await deliveries();
    expect(waiting).toMatchObject({
      status: 'received',
      query_error: 'DEPOSIT_NOT_VISIBLE',
      query_attempts: 1,
      query_claim: null,
    });
    expect(new Date(waiting.next_query_at).getTime()).toBeGreaterThan(
      new Date(waiting.queried_at).getTime(),
    );
    expect(findDeposit).toHaveBeenCalledTimes(1);

    await makeDue();
    await settle();
    expect((await ledgerOf()).balanceMinor).toBe('5000000');
    expect((await deliveries())[0].status).toBe('reconciled');
  });

  it.each([
    ['pending', 'received', 'DEPOSIT_PENDING'],
    ['failed', 'needs_attention', 'DEPOSIT_NOT_SETTLED'],
    ['unknown', 'needs_attention', 'DEPOSIT_NOT_SETTLED'],
  ] as const)(
    'credits nothing for a deposit Bitnob calls %s',
    async (status, filed, reason) => {
      await open('alice', 'va-alice');
      findDeposit.mockResolvedValue({ ...settled('tx-1', '5000000'), status });
      await deliver('event-1', 'tx-1');
      await settle();
      expect((await ledgerOf()).balanceMinor).toBe('0');
      expect((await deliveries())[0]).toMatchObject({
        status: filed,
        query_error: reason,
      });
    },
  );

  it('keeps looking while Bitnob is unreachable and hands over after six tries', async () => {
    await open('alice', 'va-alice');
    findDeposit.mockRejectedValue(new BitnobError('BITNOB_UNAVAILABLE'));
    await deliver('event-1', 'tx-1');
    await settle();
    expect((await deliveries())[0]).toMatchObject({
      status: 'received',
      query_error: 'BITNOB_UNAVAILABLE',
    });
    await pool.query(
      'UPDATE fiat_bank_notifications SET query_attempts = 5, next_query_at = now()',
    );
    await settle();
    expect((await deliveries())[0]).toMatchObject({
      status: 'needs_attention',
      query_error: 'BITNOB_UNAVAILABLE',
      query_attempts: 6,
    });
    expect((await ledgerOf()).balanceMinor).toBe('0');
  });

  it('holds a deposit for an account that is still being opened', async () => {
    await deliver('event-1', 'tx-1');
    await settle();
    expect((await deliveries())[0]).toMatchObject({
      status: 'received',
      query_error: 'ACCOUNT_UNKNOWN',
    });
    await open('alice', 'va-alice');
    await makeDue();
    await settle();
    expect((await ledgerOf()).balanceMinor).toBe('5000000');
  });

  it('never credits an account that is not active', async () => {
    await open('alice', null);
    await deliver('event-1', 'tx-1');
    await settle();
    expect(await ledgerOf()).toMatchObject({
      available: true,
      balanceMinor: null,
      entries: [],
    });
    expect(
      (await pool.query('SELECT count(*)::int AS n FROM fiat_naira_ledger'))
        .rows[0].n,
    ).toBe(0);
  });

  it('settles one delivery once when two workers reach for it together', async () => {
    await open('alice', 'va-alice');
    await pool.query(
      `INSERT INTO fiat_bank_notifications
        (id, provider, environment, merchant_id, event_id, transaction_id, signed_hash, notification)
       VALUES ($1, 'bitnob', 'sandbox', 'owned-client', 'event-1', 'tx-1', 'hash', $2)`,
      [
        randomUUID(),
        {
          eventType: 'deposit',
          requestId: 'event-1',
          merchantId: 'owned-client',
          transactionId: 'tx-1',
          reference: 'DEP_tx-1',
          virtualAccountId: 'va-alice',
          amountMinor: '5000000',
          outcome: null,
          signature: null,
        },
      ],
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    findDeposit.mockImplementation(async (account, transaction) => {
      await held;
      return settled(transaction, '5000000', account);
    });
    const other = new BitnobDepositsService(
      app.get(DbService),
      app.get(ConfigService),
      registry as unknown as BankingRegistry,
      app.get(NairaLedgerService),
    );
    const first = deposits.drain();
    while (!findDeposit.mock.calls.length)
      await new Promise((resolve) => setTimeout(resolve, 5));
    await other.drain();
    release();
    await first;
    other.onModuleDestroy();
    expect(findDeposit).toHaveBeenCalledTimes(1);
    expect((await ledgerOf()).balanceMinor).toBe('5000000');
  });

  it('credits the same deposit once whether a delivery or a catch-up finds it first', async () => {
    await open('alice', 'va-alice');
    recentDeposits.mockResolvedValue([
      settled('tx-1', '5000000'),
      { ...settled('tx-2', '900000'), status: 'pending' },
    ]);
    expect((await ledgerOf()).balanceMinor).toBe('5000000');
    expect(recentDeposits).toHaveBeenCalledWith('va-alice');
    await deliver('event-1', 'tx-1');
    await settle();
    expect((await ledgerOf()).balanceMinor).toBe('5000000');
    expect((await deliveries())[0].status).toBe('reconciled');
  });

  it('catches up at most once every fifteen seconds for one Consumer', async () => {
    await open('alice', 'va-alice');
    await open('bob', 'va-bob');
    await ledgerOf('alice');
    await ledgerOf('alice');
    expect(recentDeposits).toHaveBeenCalledTimes(1);
    await ledgerOf('bob');
    expect(recentDeposits).toHaveBeenCalledTimes(2);
    clock += 15_000;
    recentDeposits.mockResolvedValue([settled('tx-9', '100000')]);
    expect((await ledgerOf('alice')).balanceMinor).toBe('100000');
    expect(recentDeposits).toHaveBeenCalledTimes(3);
  });

  it('still shows the recorded balance when catching up fails, and tries again', async () => {
    await open('alice', 'va-alice');
    await deliver('event-1', 'tx-1');
    await settle();
    recentDeposits.mockRejectedValueOnce(new BitnobError('BITNOB_UNAVAILABLE'));
    expect((await ledgerOf()).balanceMinor).toBe('5000000');
    recentDeposits.mockResolvedValue([settled('tx-2', '100000')]);
    expect((await ledgerOf()).balanceMinor).toBe('5100000');
  });

  it('leaves trade and transfer deliveries alone', async () => {
    await open('alice', 'va-alice');
    const body = JSON.stringify({
      event: 'trade.completed',
      event_id: 'event-9',
      data: { reference: 'conv-1' },
    });
    await http()
      .post('/webhooks/bitnob')
      .set('Content-Type', 'application/json')
      .set(
        'x-bitnob-signature',
        createHmac('sha512', secret).update(body).digest('hex'),
      )
      .send(body)
      .expect(200);
    await settle();
    expect(findDeposit).not.toHaveBeenCalled();
    expect((await deliveries())[0]).toMatchObject({
      status: 'received',
      query_attempts: 0,
    });
  });

  it('is unavailable when Bitnob is not the naira provider here, and in production', async () => {
    await open('alice', 'va-alice');
    recentDeposits.mockResolvedValue([settled('tx-1', '5000000')]);
    config.FIAT_NGN_ACCOUNT_PROVIDER = 'paga';
    expect(await ledgerOf()).toMatchObject({
      available: false,
      balanceMinor: null,
    });
    config.FIAT_NGN_ACCOUNT_PROVIDER = 'bitnob';
    config.NODE_ENV = 'production';
    expect((await ledgerOf()).available).toBe(false);
    await deposits.drain();
    expect(recentDeposits).not.toHaveBeenCalled();
    expect(findDeposit).not.toHaveBeenCalled();
  });

  it('refuses entries that could not be real money', async () => {
    await open('alice', 'va-alice');
    const ledger = app.get(NairaLedgerService);
    const deposit = {
      provider: 'bitnob',
      environment: 'sandbox' as const,
      providerAccountId: 'va-alice',
      transactionId: 'tx-1',
      amountMinor: '5000000',
      reference: 'DEP_tx-1',
      occurredAt: '2026-11-27T09:59:00Z',
    };
    for (const amountMinor of ['0', '-5', '50.5', '05', ''])
      await expect(
        ledger.creditDeposit({ ...deposit, amountMinor }),
      ).rejects.toThrow('NAIRA_LEDGER_INVALID_AMOUNT');
    await expect(
      ledger.creditDeposit({ ...deposit, occurredAt: 'yesterday' }),
    ).rejects.toThrow('NAIRA_LEDGER_INVALID_TIME');
    expect(await ledger.creditDeposit(deposit)).toEqual({
      outcome: 'credited',
      ownerId: 'alice',
    });
    expect(await ledger.creditDeposit(deposit)).toEqual({
      outcome: 'already_credited',
      ownerId: 'alice',
    });
    expect(
      await ledger.creditDeposit({
        ...deposit,
        providerAccountId: 'va-nobody',
      }),
    ).toEqual({ outcome: 'account_unknown' });
    await expect(
      pool.query(
        `INSERT INTO fiat_naira_ledger
          (id, account_id, owner_id, provider, environment, kind, amount_minor, evidence_reference, occurred_at)
         SELECT $1, id, owner_id, 'bitnob', 'sandbox', 'deposit', -100, 'tx-negative', now()
         FROM fiat_bank_accounts LIMIT 1`,
        [randomUUID()],
      ),
    ).rejects.toThrow('fiat_naira_ledger_deposit_check');
  });
});
