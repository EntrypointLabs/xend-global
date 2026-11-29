import { Logger } from '@nestjs/common';
import {
  ReferralAlreadyClaimedError,
  ReferralCodeNotFoundError,
  ReferralSelfError,
  ReferralWindowClosedError,
} from './referral.errors';
import {
  CLAIM_WINDOW_MS,
  ReferralService,
  generateReferralCode,
} from './referral.service';
import type {
  LeaderboardRow,
  NewReferral,
  ReferralStore,
} from './referral.store';

const T0 = new Date('2027-03-01T09:00:00.000Z');
const after = (ms: number) => new Date(T0.getTime() + ms);

/** Holds codes and referrals the way the two tables do. */
class MemoryStore implements ReferralStore {
  codes = new Map<string, string>();
  referrals: NewReferral[] = [];
  accounts = new Map<string, { createdAt: Date; closed?: boolean }>();

  codeFor(userId: string) {
    return Promise.resolve(this.codes.get(userId) ?? null);
  }

  insertCode(userId: string, code: string) {
    const held = this.codes.get(userId);
    if (held) return Promise.resolve(held);
    if ([...this.codes.values()].includes(code)) return Promise.resolve(null);
    this.codes.set(userId, code);
    return Promise.resolve(code);
  }

  ownerOf(code: string) {
    for (const [userId, held] of this.codes) {
      if (held === code && !this.accounts.get(userId)?.closed) {
        return Promise.resolve(userId);
      }
    }
    return Promise.resolve(null);
  }

  accountCreatedAt(userId: string) {
    const account = this.accounts.get(userId);
    return Promise.resolve(
      account && !account.closed ? account.createdAt : null,
    );
  }

  referrerOf(userId: string) {
    const row = this.referrals.find((r) => r.refereeUserId === userId);
    return Promise.resolve(row?.referrerUserId ?? null);
  }

  insertReferral(row: NewReferral) {
    if (this.referrals.some((r) => r.refereeUserId === row.refereeUserId)) {
      return Promise.resolve(false);
    }
    this.referrals.push(row);
    return Promise.resolve(true);
  }

  countReferredBy(userId: string) {
    return Promise.resolve(
      this.referrals.filter(
        (r) =>
          r.referrerUserId === userId &&
          !this.accounts.get(r.refereeUserId)?.closed,
      ).length,
    );
  }

  leaderboard(limit: number): Promise<LeaderboardRow[]> {
    const counts = new Map<string, number>();
    for (const r of this.referrals) {
      if (this.accounts.get(r.refereeUserId)?.closed) continue;
      counts.set(r.referrerUserId, (counts.get(r.referrerUserId) ?? 0) + 1);
    }
    return Promise.resolve(
      [...counts.entries()]
        .map(([referrerUserId, referrals]) => ({ referrerUserId, referrals }))
        .sort((a, b) => b.referrals - a.referrals)
        .slice(0, limit),
    );
  }
}

describe('ReferralService', () => {
  let store: MemoryStore;
  let service: ReferralService;
  let minted: string[];
  let names: Map<string, string>;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    store = new MemoryStore();
    minted = ['AAAAAAA', 'BBBBBBB', 'CCCCCCC', 'DDDDDDD'];
    names = new Map();
    service = new ReferralService(
      store,
      () => minted.shift()!,
      (ids) =>
        Promise.resolve(
          new Map(
            ids.flatMap((id) => (names.has(id) ? [[id, names.get(id)!]] : [])),
          ),
        ),
    );
    store.accounts.set('ada', { createdAt: T0 });
    store.accounts.set('bo', { createdAt: T0 });
    store.accounts.set('cy', { createdAt: T0 });
  });

  describe('generateReferralCode', () => {
    it('mints seven characters from an alphabet without look-alikes', () => {
      for (let i = 0; i < 50; i++) {
        expect(generateReferralCode()).toMatch(
          /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{7}$/,
        );
      }
    });
  });

  describe('mine', () => {
    it('mints a code on first read and keeps it', async () => {
      const first = await service.mine('ada', T0);
      const second = await service.mine('ada', T0);
      expect(first.code).toBe('AAAAAAA');
      expect(second.code).toBe('AAAAAAA');
      expect(first.link).toBe('https://prydd.co/download?ref=AAAAAAA');
    });

    it('mints again when the code is already taken', async () => {
      store.codes.set('bo', 'AAAAAAA');
      expect((await service.mine('ada', T0)).code).toBe('BBBBBBB');
    });

    it('counts the open Accounts a code brought', async () => {
      const { code } = await service.mine('ada', T0);
      await service.claim('bo', code, T0);
      await service.claim('cy', code, T0);
      store.accounts.get('cy')!.closed = true;

      const mine = await service.mine('ada', T0);
      expect(mine.referrals).toBe(1);
    });

    it('says whether the Consumer can still add a code', async () => {
      expect((await service.mine('bo', T0)).canClaim).toBe(true);
      expect(
        (await service.mine('bo', after(CLAIM_WINDOW_MS + 1))).canClaim,
      ).toBe(false);

      const { code } = await service.mine('ada', T0);
      await service.claim('bo', code, T0);
      const bo = await service.mine('bo', T0);
      expect(bo).toMatchObject({ referred: true, canClaim: false });
    });
  });

  describe('claim', () => {
    let adaCode: string;
    beforeEach(async () => {
      adaCode = (await service.mine('ada', T0)).code;
    });

    it('records who brought the Consumer', async () => {
      await expect(service.claim('bo', adaCode, T0)).resolves.toEqual({
        referred: true,
      });
      expect(store.referrals).toEqual([
        {
          refereeUserId: 'bo',
          referrerUserId: 'ada',
          code: adaCode,
          createdAt: T0,
        },
      ]);
    });

    it('treats a repeat of the same claim as done', async () => {
      await service.claim('bo', adaCode, T0);
      await expect(service.claim('bo', adaCode, T0)).resolves.toEqual({
        referred: true,
      });
      expect(store.referrals).toHaveLength(1);
    });

    it('refuses an unknown code', async () => {
      await expect(service.claim('bo', 'ZZZZZZZ', T0)).rejects.toBeInstanceOf(
        ReferralCodeNotFoundError,
      );
    });

    it('refuses the code of a closed Account', async () => {
      store.accounts.get('ada')!.closed = true;
      await expect(service.claim('bo', adaCode, T0)).rejects.toBeInstanceOf(
        ReferralCodeNotFoundError,
      );
    });

    it('refuses their own code', async () => {
      await expect(service.claim('ada', adaCode, T0)).rejects.toBeInstanceOf(
        ReferralSelfError,
      );
    });

    it('refuses a second, different referrer', async () => {
      const cyCode = (await service.mine('cy', T0)).code;
      await service.claim('bo', adaCode, T0);
      await expect(service.claim('bo', cyCode, T0)).rejects.toBeInstanceOf(
        ReferralAlreadyClaimedError,
      );
    });

    it('refuses two people referring each other', async () => {
      const boCode = (await service.mine('bo', T0)).code;
      await service.claim('bo', adaCode, T0);
      await expect(service.claim('ada', boCode, T0)).rejects.toBeInstanceOf(
        ReferralSelfError,
      );
    });

    it('closes once the Account is past its first days', async () => {
      await expect(
        service.claim('bo', adaCode, after(CLAIM_WINDOW_MS + 1)),
      ).rejects.toBeInstanceOf(ReferralWindowClosedError);
      await expect(
        service.claim('bo', adaCode, after(CLAIM_WINDOW_MS)),
      ).resolves.toEqual({ referred: true });
    });
  });

  describe('leaderboard', () => {
    it('ranks by referrals, shares a rank on a tie, and names only those who chose a name', async () => {
      names.set('ada', 'ada');
      for (const id of ['d', 'e', 'f', 'g', 'h']) {
        store.accounts.set(id, { createdAt: T0 });
      }
      const ada = (await service.mine('ada', T0)).code;
      const bo = (await service.mine('bo', T0)).code;
      const cy = (await service.mine('cy', T0)).code;
      await service.claim('d', ada, T0);
      await service.claim('e', ada, T0);
      await service.claim('f', ada, T0);
      await service.claim('g', bo, T0);
      await service.claim('h', cy, T0);

      const board = await service.leaderboard(10, T0);
      expect(board).toEqual({
        generatedAt: T0.toISOString(),
        entries: [
          { rank: 1, name: 'ada', referrals: 3 },
          { rank: 2, name: null, referrals: 1 },
          { rank: 2, name: null, referrals: 1 },
        ],
      });
    });
  });
});
