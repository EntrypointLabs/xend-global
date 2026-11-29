import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { ClaimReferralResponse, Leaderboard, MyReferrals } from './dtos';
import {
  ReferralAlreadyClaimedError,
  ReferralCodeNotFoundError,
  ReferralSelfError,
  ReferralWindowClosedError,
} from './referral.errors';
import { REFERRAL_STORE, type ReferralStore } from './referral.store';

/** No 0/O or 1/I/L, so a code read aloud or off a screenshot survives. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 7;
const MINT_ATTEMPTS = 5;

/**
 * How long after creating an Account a Consumer can still say who brought
 * them. Long enough to finish sign-up and come back to it, short enough that
 * an established Account cannot be traded between friends for rank.
 */
export const CLAIM_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const SHARE_LINK_BASE = 'https://prydd.co/download';

export function generateReferralCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Each Account has one code to share. A new Consumer adds the code of
 * whoever brought them, once, in their first days; the count behind a code
 * is how many Accounts it brought that are still open.
 */
@Injectable()
export class ReferralService {
  private readonly logger = new Logger(ReferralService.name);

  constructor(
    @Inject(REFERRAL_STORE) private readonly store: ReferralStore,
    private readonly mintCode: () => string = generateReferralCode,
    /** Active Prydd Names by Consumer; only these appear by name. */
    private readonly namesOf: (
      userIds: string[],
    ) => Promise<Map<string, string>> = () =>
      Promise.resolve(new Map<string, string>()),
  ) {}

  async mine(userId: string, now = new Date()): Promise<MyReferrals> {
    const code = await this.ensureCode(userId);
    const [referrals, referrer, createdAt] = await Promise.all([
      this.store.countReferredBy(userId),
      this.store.referrerOf(userId),
      this.store.accountCreatedAt(userId),
    ]);
    return {
      code,
      link: shareLink(code),
      referrals,
      referred: referrer !== null,
      canClaim:
        referrer === null && createdAt !== null && withinWindow(createdAt, now),
    };
  }

  async claim(
    userId: string,
    code: string,
    now = new Date(),
  ): Promise<ClaimReferralResponse> {
    const referrerUserId = await this.store.ownerOf(code);
    if (!referrerUserId) throw new ReferralCodeNotFoundError();
    if (referrerUserId === userId) throw new ReferralSelfError();

    const existing = await this.store.referrerOf(userId);
    if (existing !== null) {
      // A retry of the claim that already landed is not an error.
      if (existing === referrerUserId) return { referred: true };
      throw new ReferralAlreadyClaimedError();
    }

    const createdAt = await this.store.accountCreatedAt(userId);
    if (!createdAt || !withinWindow(createdAt, now)) {
      throw new ReferralWindowClosedError();
    }

    // Two people who each enter the other's code would otherwise both count.
    if ((await this.store.referrerOf(referrerUserId)) === userId) {
      throw new ReferralSelfError();
    }

    const inserted = await this.store.insertReferral({
      refereeUserId: userId,
      referrerUserId,
      code,
      createdAt: now,
    });
    if (!inserted) {
      // Lost a race with another claim; whichever landed decides.
      if ((await this.store.referrerOf(userId)) === referrerUserId) {
        return { referred: true };
      }
      throw new ReferralAlreadyClaimedError();
    }
    this.logger.log(
      `referral.claimed referee=${userId} referrer=${referrerUserId}`,
    );
    return { referred: true };
  }

  async leaderboard(limit: number, now = new Date()): Promise<Leaderboard> {
    const rows = await this.store.leaderboard(limit);
    const names = await this.namesOf(rows.map((row) => row.referrerUserId));
    let rank = 0;
    let previous: number | null = null;
    const entries = rows.map((row, index) => {
      // Equal counts share a rank: 1, 2, 2, 4.
      if (row.referrals !== previous) rank = index + 1;
      previous = row.referrals;
      // Nobody is shown by anything they did not choose to make public.
      const name = names.get(row.referrerUserId) ?? null;
      return { rank, name, referrals: row.referrals };
    });
    return { entries, generatedAt: now.toISOString() };
  }

  private async ensureCode(userId: string): Promise<string> {
    const existing = await this.store.codeFor(userId);
    if (existing) return existing;
    for (let attempt = 0; attempt < MINT_ATTEMPTS; attempt++) {
      const held = await this.store.insertCode(userId, this.mintCode());
      if (held) return held;
    }
    throw new Error(`could not mint a unique referral code for ${userId}`);
  }
}

function withinWindow(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() <= CLAIM_WINDOW_MS;
}

export function shareLink(code: string): string {
  return `${SHARE_LINK_BASE}?ref=${encodeURIComponent(code)}`;
}
