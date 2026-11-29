import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, isNull, min } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DbService } from '../db/db.service';
import { referralCodes, referrals, users } from '../db/schema';

export const REFERRAL_STORE = Symbol('REFERRAL_STORE');

export interface NewReferral {
  refereeUserId: string;
  referrerUserId: string;
  code: string;
  createdAt: Date;
}

export interface LeaderboardRow {
  code: string;
  referrals: number;
}

/**
 * Persistence seam for referrals, so the claim rules can be tested without a
 * database.
 */
export interface ReferralStore {
  codeFor(userId: string): Promise<string | null>;

  /**
   * Saves `code` as this Consumer's. Returns the code they hold afterwards:
   * `code` on success, the existing one if another request minted first, or
   * null when `code` already belongs to someone else.
   */
  insertCode(userId: string, code: string): Promise<string | null>;

  ownerOf(code: string): Promise<string | null>;

  /** When the Account was created, or null for an unknown or closed one. */
  accountCreatedAt(userId: string): Promise<Date | null>;

  /** Who referred this Consumer, if anyone. */
  referrerOf(userId: string): Promise<string | null>;

  /** False when this Consumer already has a referral row. */
  insertReferral(row: NewReferral): Promise<boolean>;

  /** Referred Consumers whose Account is still open. */
  countReferredBy(userId: string): Promise<number>;

  /**
   * Codes with at least one referral from open Accounts, most first. Ties go
   * to whoever started referring first, so the order is stable.
   */
  leaderboard(limit: number): Promise<LeaderboardRow[]>;
}

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class DrizzleReferralStore implements ReferralStore {
  constructor(private readonly db: DbService) {}

  async codeFor(userId: string): Promise<string | null> {
    const [row] = await this.db.client
      .select({ code: referralCodes.code })
      .from(referralCodes)
      .where(eq(referralCodes.userId, userId));
    return row?.code ?? null;
  }

  async insertCode(userId: string, code: string): Promise<string | null> {
    try {
      const inserted = await this.db.client
        .insert(referralCodes)
        .values({ userId, code })
        .onConflictDoNothing({ target: referralCodes.userId })
        .returning({ code: referralCodes.code });
      if (inserted.length > 0) return inserted[0].code;
      return this.codeFor(userId);
    } catch (err) {
      if ((err as { code?: unknown }).code === UNIQUE_VIOLATION) return null;
      throw err;
    }
  }

  async ownerOf(code: string): Promise<string | null> {
    const [row] = await this.db.client
      .select({ userId: referralCodes.userId })
      .from(referralCodes)
      .innerJoin(users, eq(users.id, referralCodes.userId))
      .where(and(eq(referralCodes.code, code), isNull(users.deletedAt)));
    return row?.userId ?? null;
  }

  async accountCreatedAt(userId: string): Promise<Date | null> {
    const [row] = await this.db.client
      .select({ createdAt: users.createdAt })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt)));
    return row?.createdAt ?? null;
  }

  async referrerOf(userId: string): Promise<string | null> {
    const [row] = await this.db.client
      .select({ referrerUserId: referrals.referrerUserId })
      .from(referrals)
      .where(eq(referrals.refereeUserId, userId));
    return row?.referrerUserId ?? null;
  }

  async insertReferral(row: NewReferral): Promise<boolean> {
    const inserted = await this.db.client
      .insert(referrals)
      .values(row)
      .onConflictDoNothing({ target: referrals.refereeUserId })
      .returning({ id: referrals.refereeUserId });
    return inserted.length > 0;
  }

  async countReferredBy(userId: string): Promise<number> {
    const [row] = await this.db.client
      .select({ referred: count() })
      .from(referrals)
      .innerJoin(users, eq(users.id, referrals.refereeUserId))
      .where(
        and(eq(referrals.referrerUserId, userId), isNull(users.deletedAt)),
      );
    return row.referred;
  }

  async leaderboard(limit: number): Promise<LeaderboardRow[]> {
    const referrer = alias(users, 'referrer');
    const referred = count(referrals.refereeUserId);
    const firstReferral = min(referrals.createdAt);
    const rows = await this.db.client
      .select({ code: referralCodes.code, referrals: referred })
      .from(referrals)
      .innerJoin(users, eq(users.id, referrals.refereeUserId))
      .innerJoin(referrer, eq(referrer.id, referrals.referrerUserId))
      .innerJoin(
        referralCodes,
        eq(referralCodes.userId, referrals.referrerUserId),
      )
      .where(and(isNull(users.deletedAt), isNull(referrer.deletedAt)))
      .groupBy(referralCodes.code)
      .orderBy(desc(referred), firstReferral)
      .limit(limit);
    return rows;
  }
}
