/** Opt-in real PostgreSQL checks; only this test's random schema is touched. */
import type { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../db/db.service';
import { pryddNames, users } from '../db/schema';
import { DrizzleNamesStore } from './names.store';

const DATABASE_URL = process.env.CONSUMER_PG_TEST_DATABASE_URL;
const describePg = DATABASE_URL ? describe : describe.skip;

const DRIZZLE = join(__dirname, '..', '..', 'drizzle');

describePg('Prydd Names, on PostgreSQL', () => {
  const namespace = `names_test_${randomBytes(6).toString('hex')}`;
  let admin: Pool;
  let db: DbService;
  let store: DrizzleNamesStore;
  let nextConsumer = 0;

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
    store = new DrizzleNamesStore(db);
  }, 60_000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await admin.end();
    }
  });

  async function consumer(): Promise<string> {
    nextConsumer += 1;
    const [row] = await db.client
      .insert(users)
      .values({ email: `names-${nextConsumer}@example.com` })
      .returning({ id: users.id });
    return row.id;
  }

  const T0 = new Date('2027-03-01T09:00:00.000Z');

  it('allows one live row per name and per Consumer, but keeps released ones', async () => {
    const tolu = await consumer();
    const ada = await consumer();

    const first = await store.insertClaiming({
      userId: tolu,
      name: 'tolu',
      ownerAddress: 'VaultTolu',
      createdAt: T0,
    });
    expect(first).not.toBeNull();
    // Same name, someone else.
    expect(
      await store.insertClaiming({
        userId: ada,
        name: 'tolu',
        ownerAddress: 'VaultAda',
        createdAt: T0,
      }),
    ).toBeNull();
    // Same Consumer, second name.
    expect(
      await store.insertClaiming({
        userId: tolu,
        name: 'tolu-two',
        ownerAddress: 'VaultTolu',
        createdAt: T0,
      }),
    ).toBeNull();

    await store.markActive(first!.id, 'sig');
    expect(await store.activeNamesFor([tolu, ada])).toEqual(
      new Map([[tolu, 'tolu']]),
    );

    const releasedAt = new Date(T0.getTime() + 1000);
    await store.markReleased(first!.id, 'sig-release', releasedAt);
    expect(await store.liveForName('tolu')).toBeNull();
    expect((await store.releasedSince('tolu', T0))?.userId).toBe(tolu);
    expect(await store.releasedSince('tolu', releasedAt)).toBeNull();

    // Free again once released.
    expect(
      await store.insertClaiming({
        userId: ada,
        name: 'tolu',
        ownerAddress: 'VaultAda',
        createdAt: releasedAt,
      }),
    ).not.toBeNull();
  });

  it('refuses a released row without a release time', async () => {
    const tolu = await consumer();
    const row = await store.insertClaiming({
      userId: tolu,
      name: 'lone',
      ownerAddress: 'VaultLone',
      createdAt: T0,
    });
    await expect(
      db.client
        .update(pryddNames)
        .set({ status: 'released' })
        .where(eq(pryddNames.id, row!.id)),
    ).rejects.toBeTruthy();
  });
});
