import { Logger } from '@nestjs/common';
import { checkName } from './name-rules';
import type { NamesChain } from './names-chain';
import {
  NameAlreadyHeldError,
  NameChainError,
  NameInvalidError,
  NameNeedsAccountError,
  NameNotHeldError,
  NameTakenError,
  NamesUnavailableError,
} from './names.errors';
import { NamesService, RELEASE_HOLD_MS } from './names.service';
import type { NameRow, NamesStore } from './names.store';

const T0 = new Date('2027-03-01T09:00:00.000Z');
const after = (ms: number) => new Date(T0.getTime() + ms);
const AUTHORITY = 'Authority1111111111111111111111111111111111';

class MemoryStore implements NamesStore {
  rows: NameRow[] = [];
  vaults = new Map<string, string>();

  oneAtATime<T>(_name: string, fn: () => Promise<T>) {
    return fn();
  }
  vaultOf(userId: string) {
    return Promise.resolve(this.vaults.get(userId) ?? null);
  }
  liveForUser(userId: string) {
    return Promise.resolve(
      this.rows.find((r) => r.userId === userId && r.status !== 'released') ??
        null,
    );
  }
  liveForName(name: string) {
    return Promise.resolve(
      this.rows.find((r) => r.name === name && r.status !== 'released') ?? null,
    );
  }
  releasedSince(name: string, since: Date) {
    const hits = this.rows
      .filter((r) => r.name === name && r.releasedAt && r.releasedAt > since)
      .sort((a, b) => b.releasedAt!.getTime() - a.releasedAt!.getTime());
    return Promise.resolve(hits[0] ?? null);
  }
  insertClaiming(row: { userId: string; name: string; ownerAddress: string }) {
    const clash = this.rows.some(
      (r) =>
        r.status !== 'released' &&
        (r.userId === row.userId || r.name === row.name),
    );
    if (clash) return Promise.resolve(null);
    const inserted: NameRow = {
      id: `n${this.rows.length + 1}`,
      ...row,
      status: 'claiming',
      claimSignature: null,
      releasedAt: null,
    };
    this.rows.push(inserted);
    return Promise.resolve(inserted);
  }
  markActive(id: string, signature: string | null) {
    const row = this.rows.find((r) => r.id === id)!;
    row.status = 'active';
    row.claimSignature = signature;
    return Promise.resolve();
  }
  markReleased(id: string, _signature: string | null, at: Date) {
    const row = this.rows.find((r) => r.id === id)!;
    row.status = 'released';
    row.releasedAt = at;
    return Promise.resolve();
  }
  deleteClaiming(id: string) {
    this.rows = this.rows.filter((r) => r.id !== id);
    return Promise.resolve();
  }
  activeNamesFor(userIds: string[]) {
    return Promise.resolve(
      new Map(
        this.rows
          .filter((r) => r.status === 'active' && userIds.includes(r.userId))
          .map((r) => [r.userId, r.name]),
      ),
    );
  }
}

/** Name accounts by label, the way the name program holds them. */
class MemoryChain implements NamesChain {
  readonly parent = 'prydd';
  canWrite = true;
  readonly authorityAddress = AUTHORITY;
  owners = new Map<string, string>();
  failNextClaim: 'before' | 'after-landing' | null = null;

  ownerOf(name: string) {
    return Promise.resolve(this.owners.get(name) ?? null);
  }
  claim(name: string, owner: string) {
    if (this.owners.has(name)) return Promise.reject(new Error('exists'));
    if (this.failNextClaim === 'before') {
      this.failNextClaim = null;
      return Promise.reject(new Error('blockhash expired'));
    }
    this.owners.set(name, owner);
    if (this.failNextClaim === 'after-landing') {
      this.failNextClaim = null;
      return Promise.reject(new Error('confirmation timed out'));
    }
    return Promise.resolve(`sig-claim-${name}`);
  }
  release(name: string) {
    this.owners.delete(name);
    return Promise.resolve(`sig-release-${name}`);
  }
}

describe('name rules', () => {
  it.each([
    ['tolu', null],
    ['tolu-a', null],
    ['t0lu99', null],
    ['to', 'too_short'],
    ['a'.repeat(21), 'too_long'],
    ['Tolu', 'invalid_characters'],
    ['-tolu', 'invalid_characters'],
    ['tolu-', 'invalid_characters'],
    ['to--lu', 'invalid_characters'],
    ['to_lu', 'invalid_characters'],
    ['tolu.a', 'invalid_characters'],
    ['pay', 'reserved'],
    ['www', 'reserved'],
    ['prydd-team', 'blocked'],
    ['the-pry-dd', 'blocked'],
    ['support-desk', 'blocked'],
    ['big-scam', 'blocked'],
    ['shittu', null],
    ['nazir', null],
    ['grapefruit', null],
  ])('%s -> %s', (name, rejection) => {
    expect(checkName(name)).toBe(rejection);
  });
});

describe('NamesService', () => {
  let store: MemoryStore;
  let chain: MemoryChain;
  let service: NamesService;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    store = new MemoryStore();
    chain = new MemoryChain();
    service = new NamesService(store, chain, 'prydd.co');
    store.vaults.set('tolu-user', 'VaultTolu');
    store.vaults.set('ada-user', 'VaultAda');
  });

  describe('claim', () => {
    it('creates the name on-chain, owned by the vault', async () => {
      const claimed = await service.claim('tolu-user', '  Tolu ', T0);
      expect(claimed).toEqual({
        name: 'tolu',
        snsName: 'tolu.prydd.sns',
        url: 'https://tolu.prydd.co',
        address: 'VaultTolu',
      });
      expect(chain.owners.get('tolu')).toBe('VaultTolu');
      expect(store.rows[0]).toMatchObject({
        status: 'active',
        claimSignature: 'sig-claim-tolu',
      });
    });

    it('refuses a name that breaks the rules', async () => {
      await expect(service.claim('tolu-user', 'pay', T0)).rejects.toEqual(
        expect.objectContaining({ code: 'NAME_INVALID', reason: 'reserved' }),
      );
      await expect(service.claim('tolu-user', 'no', T0)).rejects.toBeInstanceOf(
        NameInvalidError,
      );
    });

    it('refuses before the Account exists', async () => {
      await expect(service.claim('nobody', 'tolu', T0)).rejects.toBeInstanceOf(
        NameNeedsAccountError,
      );
    });

    it('refuses when claims are switched off', async () => {
      expect(service.claimsOpen).toBe(true);
      chain.canWrite = false;
      expect(service.claimsOpen).toBe(false);
      await expect(
        service.claim('tolu-user', 'tolu', T0),
      ).rejects.toBeInstanceOf(NamesUnavailableError);
    });

    it('refuses a name someone else holds', async () => {
      await service.claim('ada-user', 'tolu', T0);
      await expect(
        service.claim('tolu-user', 'tolu', T0),
      ).rejects.toBeInstanceOf(NameTakenError);
    });

    it('refuses a name that exists on-chain without a record here', async () => {
      chain.owners.set('tolu', 'SomeoneElse');
      await expect(
        service.claim('tolu-user', 'tolu', T0),
      ).rejects.toBeInstanceOf(NameTakenError);
    });

    it('allows one name per Consumer', async () => {
      await service.claim('tolu-user', 'tolu', T0);
      await expect(
        service.claim('tolu-user', 'tolu-two', T0),
      ).rejects.toBeInstanceOf(NameAlreadyHeldError);
    });

    it('forgets a claim whose transaction never landed', async () => {
      chain.failNextClaim = 'before';
      await expect(
        service.claim('tolu-user', 'tolu', T0),
      ).rejects.toBeInstanceOf(NameChainError);
      expect(store.rows).toHaveLength(0);
      await expect(service.claim('tolu-user', 'tolu', T0)).resolves.toEqual(
        expect.objectContaining({ name: 'tolu' }),
      );
    });

    it('keeps a claim that landed even though confirming it failed', async () => {
      chain.failNextClaim = 'after-landing';
      await expect(service.claim('tolu-user', 'tolu', T0)).resolves.toEqual(
        expect.objectContaining({ address: 'VaultTolu' }),
      );
      expect(store.rows[0].status).toBe('active');
    });
  });

  describe('release', () => {
    it('takes the name off-chain and frees the Consumer to pick another', async () => {
      await service.claim('tolu-user', 'tolu', T0);
      await service.release('tolu-user', after(1000));
      expect(chain.owners.has('tolu')).toBe(false);
      expect(await service.mine('tolu-user')).toBeNull();
      await expect(
        service.claim('tolu-user', 'tolu-two', after(2000)),
      ).resolves.toEqual(expect.objectContaining({ name: 'tolu-two' }));
    });

    it('holds a released name back from others for a while', async () => {
      await service.claim('tolu-user', 'tolu', T0);
      await service.release('tolu-user', T0);

      await expect(
        service.claim('ada-user', 'tolu', after(RELEASE_HOLD_MS - 1)),
      ).rejects.toBeInstanceOf(NameTakenError);
      await expect(
        service.claim('ada-user', 'tolu', after(RELEASE_HOLD_MS + 1)),
      ).resolves.toEqual(expect.objectContaining({ address: 'VaultAda' }));
    });

    it('lets whoever released a name take it back during the hold', async () => {
      await service.claim('tolu-user', 'tolu', T0);
      await service.release('tolu-user', T0);
      await expect(
        service.claim('tolu-user', 'tolu', after(1000)),
      ).resolves.toEqual(expect.objectContaining({ name: 'tolu' }));
    });

    it('refuses when there is nothing to release', async () => {
      await expect(service.release('tolu-user')).rejects.toBeInstanceOf(
        NameNotHeldError,
      );
    });
  });

  describe('releaseIfHeld (account closing)', () => {
    it('takes a held name off-chain', async () => {
      await service.claim('tolu-user', 'tolu', T0);
      await service.releaseIfHeld('tolu-user', after(1000));
      expect(chain.owners.has('tolu')).toBe(false);
      expect(await service.mine('tolu-user')).toBeNull();
    });

    it('does nothing for an Account without a name, even with claims off', async () => {
      chain.canWrite = false;
      await expect(service.releaseIfHeld('tolu-user')).resolves.toBeUndefined();
    });
  });

  describe('lookup', () => {
    it('reads the address from the chain', async () => {
      chain.owners.set('tolu', 'VaultTolu');
      await expect(service.lookup('TOLU')).resolves.toEqual({
        name: 'tolu',
        snsName: 'tolu.prydd.sns',
        url: 'https://tolu.prydd.co',
        address: 'VaultTolu',
      });
    });

    it('finds nothing for a missing name, a malformed one, or one Prydd still holds', async () => {
      chain.owners.set('held', AUTHORITY);
      await expect(service.lookup('nobody')).resolves.toBeNull();
      await expect(service.lookup('not a name')).resolves.toBeNull();
      await expect(service.lookup('held')).resolves.toBeNull();
    });
  });

  describe('availability', () => {
    it('explains why a name cannot be had', async () => {
      await service.claim('ada-user', 'ada', T0);
      await expect(
        service.availability('tolu-user', 'ada', T0),
      ).resolves.toEqual({ name: 'ada', available: false, reason: 'taken' });
      await expect(
        service.availability('tolu-user', 'pay', T0),
      ).resolves.toEqual({ name: 'pay', available: false, reason: 'reserved' });
      await expect(
        service.availability('tolu-user', 'Tolu', T0),
      ).resolves.toEqual({ name: 'tolu', available: true });
    });
  });
});

describe('NamesService with minting paused', () => {
  let store: MemoryStore;
  let chain: MemoryChain;
  let service: NamesService;
  let claimSpy: jest.SpyInstance;
  let releaseSpy: jest.SpyInstance;
  let ownerOfSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    store = new MemoryStore();
    chain = new MemoryChain();
    // No names authority: nothing may reach the chain.
    chain.canWrite = false;
    claimSpy = jest.spyOn(chain, 'claim');
    releaseSpy = jest.spyOn(chain, 'release');
    ownerOfSpy = jest.spyOn(chain, 'ownerOf');
    service = new NamesService(store, chain, 'prydd.co', false);
    store.vaults.set('tolu-user', 'VaultTolu');
    store.vaults.set('ada-user', 'VaultAda');
  });

  it('claims without a names key and never touches the chain', async () => {
    expect(service.claimsOpen).toBe(true);
    await expect(service.claim('tolu-user', 'Tolu', T0)).resolves.toEqual({
      name: 'tolu',
      snsName: null,
      url: 'https://tolu.prydd.co',
      address: 'VaultTolu',
    });
    expect(await service.mine('tolu-user')).toEqual(
      expect.objectContaining({ name: 'tolu', address: 'VaultTolu' }),
    );
    expect(claimSpy).not.toHaveBeenCalled();
    expect(ownerOfSpy).not.toHaveBeenCalled();
  });

  it('looks names up in our table, so Send can resolve tolu', async () => {
    await service.claim('tolu-user', 'tolu', T0);
    await expect(service.lookup('TOLU')).resolves.toEqual(
      expect.objectContaining({ address: 'VaultTolu' }),
    );
    await expect(service.lookup('nobody')).resolves.toBeNull();
    expect(ownerOfSpy).not.toHaveBeenCalled();
  });

  it('keeps one name per person and per Account', async () => {
    await service.claim('tolu-user', 'tolu', T0);
    await expect(
      service.claim('ada-user', 'tolu', after(1000)),
    ).rejects.toBeInstanceOf(NameTakenError);
  });

  it('releases without the chain and holds the name back from others', async () => {
    await service.claim('tolu-user', 'tolu', T0);
    await service.releaseIfHeld('tolu-user', after(1000));
    expect(await service.mine('tolu-user')).toBeNull();
    expect(await service.lookup('tolu')).toBeNull();
    expect(releaseSpy).not.toHaveBeenCalled();
    await expect(
      service.claim('ada-user', 'tolu', after(2000)),
    ).rejects.toBeInstanceOf(NameTakenError);
  });
});
