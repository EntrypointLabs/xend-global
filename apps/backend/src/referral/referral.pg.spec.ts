/** Opt-in real PostgreSQL checks; only this test's random schema is touched. */
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../db/db.service';
import { users } from '../db/schema';
import { ReferralAlreadyClaimedError } from './referral.errors';
import { ReferralService } from './referral.service';
import { DrizzleReferralStore } from './referral.store';

const DATABASE_URL = process.env.CONSUMER_PG_TEST_DATABASE_URL;
const describePg = DATABASE_URL ? describe : describe.skip;

const DRIZZLE = join(__dirname, '..', '..', 'drizzle');

describePg('Referrals, on PostgreSQL', () => {
  const namespace = `referrals_test_${randomBytes(6).toString('hex')}`;
  let admin: Pool;
  let db: DbService;
  let service: ReferralService;
  let nextConsumer = 0;
  const names = new Map<string, string>();

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    await admin.query(`CREATE SCHEMA "${namespace}"`);

    const scoped = new URL(DATABASE_URL!);
    scoped.searchParams.set('options', `-c search_path=${namespace}`);
    const migrate = new Pool({ connectionString: scoped.toString(), max: 1 });
    const journal = JSON.parse(
      readFileSync(join(DRIZZLE, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { tag: string }[] };
    for (const { tag } of journal.entries) {
      const migration = readFileSync(join(DRIZZLE, `${tag}.sql`), 'utf8');
      for (const statement of migration
        .replaceAll('"public".', `"${namespace}".`)
        .split('--> statement-breakpoint')) {
        if (statement.trim() !== '') await migrate.query(statement);
      }
    }
    await migrate.end();

    db = new DbService({
      getOrThrow: () => scoped.toString(),
      get: () => undefined,
    } as unknown as ConfigService);
    await db.onModuleInit();
    service = new ReferralService(
      new DrizzleReferralStore(db),
      undefined,
      (ids) =>
        Promise.resolve(
          new Map(
            ids.flatMap((id) => (names.has(id) ? [[id, names.get(id)!]] : [])),
          ),
        ),
    );
  }, 60_000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await admin.end();
    }
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  async function consumer(): Promise<string> {
    nextConsumer += 1;
    const [row] = await db.client
      .insert(users)
      .values({ email: `referral-${nextConsumer}@example.com` })
      .returning({ id: users.id });
    return row.id;
  }

  it('mints one code per Consumer, even when asked twice at once', async () => {
    const ada = await consumer();
    const [a, b] = await Promise.all([service.mine(ada), service.mine(ada)]);
    expect(a.code).toBe(b.code);
    expect(a.code).toMatch(/^[A-Z2-9]{7}$/);
  });

  it('counts referrals, leaves closed Accounts out, and ranks the board', async () => {
    const ada = await consumer();
    const bo = await consumer();
    const adaCode = (await service.mine(ada)).code;
    const boCode = (await service.mine(bo)).code;
    names.set(ada, `ada-${ada}`);
    names.set(bo, `bo-${bo}`);

    const friends = await Promise.all([1, 2, 3].map(() => consumer()));
    for (const friend of friends) await service.claim(friend, adaCode);
    await service.claim(await consumer(), boCode);

    await db.client
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, friends[2]));

    expect((await service.mine(ada)).referrals).toBe(2);

    const board = await service.leaderboard(50);
    const ours = board.entries.filter((e) =>
      [names.get(ada), names.get(bo)].includes(e.name ?? undefined),
    );
    expect(ours.map((e) => [e.name, e.referrals])).toEqual([
      [names.get(ada), 2],
      [names.get(bo), 1],
    ]);
  });

  it('keeps one referrer when two claims race', async () => {
    const ada = await consumer();
    const bo = await consumer();
    const newcomer = await consumer();
    const adaCode = (await service.mine(ada)).code;
    const boCode = (await service.mine(bo)).code;

    const results = await Promise.allSettled([
      service.claim(newcomer, adaCode),
      service.claim(newcomer, boCode),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ReferralAlreadyClaimedError);
    const counts = [
      (await service.mine(ada)).referrals,
      (await service.mine(bo)).referrals,
    ];
    expect(counts.sort()).toEqual([0, 1]);
  });
});
