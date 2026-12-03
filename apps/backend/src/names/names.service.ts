import { Inject, Injectable, Logger } from '@nestjs/common';
import { checkName, normalizeName, type NameRejection } from './name-rules';
import { NAMES_CHAIN, type NamesChain } from './names-chain';
import {
  NameAlreadyHeldError,
  NameChainError,
  NameInvalidError,
  NameNeedsAccountError,
  NameNotHeldError,
  NameTakenError,
  NamesUnavailableError,
} from './names.errors';
import { NAMES_STORE, type NamesStore } from './names.store';

/**
 * How long a released name is held back from everyone but whoever released
 * it, so dropping a name never hands it straight to someone waiting to
 * impersonate them.
 */
export const RELEASE_HOLD_MS = 30 * 24 * 60 * 60 * 1000;

export interface PryddName {
  /** `tolu` */
  name: string;
  /** `tolu.prydd.sns`, or null while names are not minted on-chain. */
  snsName: string | null;
  /** `https://tolu.prydd.co` */
  url: string;
  /** The Consumer's vault: where payments to the name go. */
  address: string;
}

export type Availability =
  | { name: string; available: true }
  | { name: string; available: false; reason: NameRejection | 'taken' };

@Injectable()
export class NamesService {
  private readonly logger = new Logger(NamesService.name);

  constructor(
    @Inject(NAMES_STORE) private readonly store: NamesStore,
    @Inject(NAMES_CHAIN) private readonly chain: NamesChain,
    private readonly webHost: string = 'prydd.co',
    /**
     * Whether claiming also mints `<name>.prydd.sns`. Off, a name is a Prydd
     * name kept in our table: `tolu` in the app and `tolu.prydd.co` on the
     * web, with no chain call and no rent. The on-chain path stays for later.
     */
    private readonly onChain: boolean = true,
  ) {}

  describe(name: string, address: string): PryddName {
    return {
      name,
      snsName: this.onChain ? `${name}.${this.chain.parent}.sns` : null,
      url: `https://${name}.${this.webHost}`,
      address,
    };
  }

  /**
   * What anyone sees for a name. On-chain, read from the chain and never from
   * our table; while minting is paused, from our table.
   */
  async lookup(input: string): Promise<PryddName | null> {
    const name = normalizeName(input);
    // Anything that is not a DNS label cannot be a subdomain; skip the RPC.
    if (!/^[a-z0-9-]{1,63}$/.test(name)) return null;
    if (!this.onChain) {
      const row = await this.store.liveForName(name);
      return row && row.status === 'active'
        ? this.describe(row.name, row.ownerAddress)
        : null;
    }
    const owner = await this.chain.ownerOf(name);
    if (!owner || owner === this.chain.authorityAddress) return null;
    return this.describe(name, owner);
  }

  /** Whether a name can be claimed now: on-chain, only once the names authority is set. */
  get claimsOpen(): boolean {
    return !this.onChain || this.chain.canWrite;
  }

  async mine(userId: string): Promise<PryddName | null> {
    const row = await this.store.liveForUser(userId);
    if (!row || row.status !== 'active') return null;
    return this.describe(row.name, row.ownerAddress);
  }

  async availability(
    userId: string,
    input: string,
    now = new Date(),
  ): Promise<Availability> {
    const name = normalizeName(input);
    const rejection = checkName(name);
    if (rejection) return { name, available: false, reason: rejection };
    const taken = await this.isTaken(userId, name, now);
    return taken
      ? { name, available: false, reason: 'taken' }
      : { name, available: true };
  }

  async claim(
    userId: string,
    input: string,
    now = new Date(),
  ): Promise<PryddName> {
    const name = normalizeName(input);
    const rejection = checkName(name);
    if (rejection) throw new NameInvalidError(rejection);
    if (!this.claimsOpen) throw new NamesUnavailableError();

    const vault = await this.store.vaultOf(userId);
    if (!vault) throw new NameNeedsAccountError();
    if (await this.store.liveForUser(userId)) throw new NameAlreadyHeldError();

    return this.store.oneAtATime(name, async () => {
      if (await this.isTaken(userId, name, now)) throw new NameTakenError();

      const row = await this.store.insertClaiming({
        userId,
        name,
        ownerAddress: vault,
        createdAt: now,
      });
      // Another claim of theirs landed between the check above and here.
      if (!row) throw new NameAlreadyHeldError();

      if (!this.onChain) {
        await this.store.markActive(row.id, null);
        this.logger.log(
          `names.claimed name=${name} user_id=${userId} onchain=false`,
        );
        return this.describe(name, vault);
      }

      let signature: string | null;
      try {
        signature = await this.chain.claim(name, vault);
      } catch (err) {
        // A transaction can land after its confirmation timed out. Read the
        // chain before deciding the claim failed.
        const owner = await this.chain.ownerOf(name).catch(() => null);
        if (owner !== vault) {
          await this.store.deleteClaiming(row.id);
          this.logger.warn(
            `names.claim.failed name=${name} user_id=${userId} err=${(err as Error).message}`,
          );
          throw new NameChainError(err);
        }
        signature = null;
      }
      await this.store.markActive(row.id, signature);
      this.logger.log(
        `names.claimed name=${name} user_id=${userId} signature=${signature ?? 'unknown'}`,
      );
      return this.describe(name, vault);
    });
  }

  /**
   * Account closing: a name must not keep pointing at a vault nobody can use,
   * so a held name is taken back first and the close waits on it.
   */
  async releaseIfHeld(userId: string, now = new Date()): Promise<void> {
    if (!(await this.store.liveForUser(userId))) return;
    await this.release(userId, now);
  }

  async release(userId: string, now = new Date()): Promise<void> {
    const held = await this.store.liveForUser(userId);
    if (!held) throw new NameNotHeldError();
    if (!this.onChain) {
      await this.store.oneAtATime(held.name, () =>
        this.store.markReleased(held.id, null, now),
      );
      this.logger.log(
        `names.released name=${held.name} user_id=${userId} onchain=false`,
      );
      return;
    }
    if (!this.chain.canWrite) throw new NamesUnavailableError();

    await this.store.oneAtATime(held.name, async () => {
      const owner = await this.chain.ownerOf(held.name);
      let signature: string | null = null;
      // Already gone from the chain: only our record is left to close.
      if (owner && owner !== this.chain.authorityAddress) {
        try {
          signature = await this.chain.release(held.name, owner);
        } catch (err) {
          if (
            (await this.chain.ownerOf(held.name).catch(() => owner)) !== null
          ) {
            throw new NameChainError(err);
          }
        }
      }
      await this.store.markReleased(held.id, signature, now);
      this.logger.log(
        `names.released name=${held.name} user_id=${userId} signature=${signature ?? 'none'}`,
      );
    });
  }

  private async isTaken(
    userId: string,
    name: string,
    now: Date,
  ): Promise<boolean> {
    const live = await this.store.liveForName(name);
    if (live) return true;
    const released = await this.store.releasedSince(
      name,
      new Date(now.getTime() - RELEASE_HOLD_MS),
    );
    if (released && released.userId !== userId) return true;
    if (!this.onChain) return false;
    // Anything already on-chain under the parent that we did not record.
    const owner = await this.chain.ownerOf(name);
    return owner !== null;
  }
}
