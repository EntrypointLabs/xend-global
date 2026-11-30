import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, ne } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { pryddNames, squadsAccounts } from '../db/schema';

export const NAMES_STORE = Symbol('NAMES_STORE');

export type NameStatus = 'claiming' | 'active' | 'released';

export interface NameRow {
  id: string;
  userId: string;
  name: string;
  ownerAddress: string;
  status: NameStatus;
  claimSignature: string | null;
  releasedAt: Date | null;
}

/** Persistence seam for names, so the claim rules can be tested without a database. */
export interface NamesStore {
  /**
   * Runs `fn` with every other claim or release of `name` held back until it
   * is done. A claim checks, sends a transaction and writes; two side by side
   * would each see the name free.
   */
  oneAtATime<T>(name: string, fn: () => Promise<T>): Promise<T>;

  /** The Consumer's vault, or null before their Account exists. */
  vaultOf(userId: string): Promise<string | null>;

  /** The Consumer's name that is claiming or active, if any. */
  liveForUser(userId: string): Promise<NameRow | null>;

  /** The claiming or active row for `name`, if any. */
  liveForName(name: string): Promise<NameRow | null>;

  /** Whoever released `name` most recently after `since`, if anyone did. */
  releasedSince(name: string, since: Date): Promise<NameRow | null>;

  /** Null when the Consumer or the name already has a live row. */
  insertClaiming(row: {
    userId: string;
    name: string;
    ownerAddress: string;
    createdAt: Date;
  }): Promise<NameRow | null>;

  markActive(id: string, signature: string | null): Promise<void>;
  markReleased(id: string, signature: string | null, at: Date): Promise<void>;
  /** Forget a claim whose transaction never landed. */
  deleteClaiming(id: string): Promise<void>;

  /** Active names by Consumer, for the leaderboard. */
  activeNamesFor(userIds: string[]): Promise<Map<string, string>>;
}

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class DrizzleNamesStore implements NamesStore {
  constructor(private readonly db: DbService) {}

  oneAtATime<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.db.withAdvisoryLock(`prydd-name:${name}`, fn);
  }

  async vaultOf(userId: string): Promise<string | null> {
    const [row] = await this.db.client
      .select({ vault: squadsAccounts.vaultAddress })
      .from(squadsAccounts)
      .where(eq(squadsAccounts.userId, userId));
    return row?.vault ?? null;
  }

  async liveForUser(userId: string): Promise<NameRow | null> {
    const [row] = await this.db.client
      .select()
      .from(pryddNames)
      .where(
        and(eq(pryddNames.userId, userId), ne(pryddNames.status, 'released')),
      );
    return (row as NameRow | undefined) ?? null;
  }

  async liveForName(name: string): Promise<NameRow | null> {
    const [row] = await this.db.client
      .select()
      .from(pryddNames)
      .where(and(eq(pryddNames.name, name), ne(pryddNames.status, 'released')));
    return (row as NameRow | undefined) ?? null;
  }

  async releasedSince(name: string, since: Date): Promise<NameRow | null> {
    const [row] = await this.db.client
      .select()
      .from(pryddNames)
      .where(and(eq(pryddNames.name, name), gt(pryddNames.releasedAt, since)))
      .orderBy(desc(pryddNames.releasedAt))
      .limit(1);
    return (row as NameRow | undefined) ?? null;
  }

  async insertClaiming(row: {
    userId: string;
    name: string;
    ownerAddress: string;
    createdAt: Date;
  }): Promise<NameRow | null> {
    try {
      const [inserted] = await this.db.client
        .insert(pryddNames)
        .values({ ...row, status: 'claiming' })
        .returning();
      return inserted as NameRow;
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      if ((e.cause?.code ?? e.code) === UNIQUE_VIOLATION) return null;
      throw err;
    }
  }

  async markActive(id: string, signature: string | null): Promise<void> {
    await this.db.client
      .update(pryddNames)
      .set({ status: 'active', claimSignature: signature })
      .where(eq(pryddNames.id, id));
  }

  async markReleased(
    id: string,
    signature: string | null,
    at: Date,
  ): Promise<void> {
    await this.db.client
      .update(pryddNames)
      .set({ status: 'released', releaseSignature: signature, releasedAt: at })
      .where(eq(pryddNames.id, id));
  }

  async deleteClaiming(id: string): Promise<void> {
    await this.db.client
      .delete(pryddNames)
      .where(and(eq(pryddNames.id, id), eq(pryddNames.status, 'claiming')));
  }

  async activeNamesFor(userIds: string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.db.client
      .select({ userId: pryddNames.userId, name: pryddNames.name })
      .from(pryddNames)
      .where(
        and(
          inArray(pryddNames.userId, userIds),
          eq(pryddNames.status, 'active'),
        ),
      );
    return new Map(rows.map((r) => [r.userId, r.name]));
  }
}
