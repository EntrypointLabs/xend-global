import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getBase58Encoder } from '@solana/kit';
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import {
  NAME_PROGRAM_ID,
  NameRegistryState,
  createSubdomain,
  deleteInstruction,
  devnet,
  getDomainKeySync,
  transferInstruction,
} from '@bonfida/spl-name-service';

export const NAMES_CHAIN = Symbol('NAMES_CHAIN');

/**
 * The Solana Name Service, as far as Prydd Names need it.
 *
 * Prydd owns the parent domain (`prydd.sns`, shown as `.sol` before SNS
 * renamed it in 2026). Claiming creates `<name>.prydd.sns` and hands it to the Consumer's vault, so every wallet
 * resolves it to their Account without reading any record. Prydd keeps the
 * power to take it back, because the name program lets the parent's owner
 * move a subdomain without the subdomain owner's signature.
 */
export interface NamesChain {
  /** `prydd`, for `prydd.sns`. */
  readonly parent: string;
  /** Whether this process can sign claims and releases. Reads work without. */
  readonly canWrite: boolean;
  /** The address `<name>.prydd.sns` resolves to, or null when it doesn't exist. */
  ownerOf(name: string): Promise<string | null>;
  /** The parent's own address: a name it owns is not handed to anyone. */
  readonly authorityAddress: string | null;
  /** Creates the name and points it at `owner`. Returns the signature. */
  claim(name: string, owner: string): Promise<string>;
  /** Takes the name back from `currentOwner` and deletes it. */
  release(name: string, currentOwner: string): Promise<string>;
}

const CONFIRM_COMMITMENT = 'confirmed' as const;

@Injectable()
export class Web3NamesChain implements NamesChain {
  private readonly logger = new Logger(Web3NamesChain.name);
  readonly parent: string;
  private readonly cluster: 'devnet' | 'mainnet';
  private readonly connection: Connection;
  private readonly authority: Keypair | null;

  constructor(config: ConfigService) {
    this.parent = config.get<string>('PRYDD_NAMES_PARENT') ?? 'prydd';
    this.cluster =
      config.get<'devnet' | 'mainnet'>('SOLANA_CLUSTER') ?? 'devnet';
    const rpc =
      config.get<string>('PRYDD_NAMES_RPC_URL') ||
      config.getOrThrow<string>('SOLANA_PUBLIC_RPC_URL');
    this.connection = new Connection(rpc, CONFIRM_COMMITMENT);
    const secret = config.get<string>('PRYDD_NAMES_AUTHORITY_SECRET_KEY');
    this.authority = secret
      ? Keypair.fromSecretKey(
          Uint8Array.from(getBase58Encoder().encode(secret)),
        )
      : null;
    // The address only. NEVER log the secret key.
    this.logger.log(
      `names.chain.ready cluster=${this.cluster} parent=${this.parent}.sns authority=${this.authority?.publicKey.toBase58() ?? 'none'}`,
    );
  }

  get canWrite(): boolean {
    return this.authority !== null;
  }

  get authorityAddress(): string | null {
    return this.authority?.publicKey.toBase58() ?? null;
  }

  async ownerOf(name: string): Promise<string | null> {
    const key = this.keyOf(name).pubkey;
    const info = await this.connection.getAccountInfo(key);
    if (!info) return null;
    const { registry, nftOwner } = await NameRegistryState.retrieve(
      this.connection,
      key,
    );
    return (nftOwner ?? registry.owner).toBase58();
  }

  async claim(name: string, owner: string): Promise<string> {
    const authority = this.requireAuthority();
    const domain = this.domainOf(name);
    const { pubkey } = this.keyOf(name);

    // Space 0: the name carries no data of its own, only its owner, and
    // every byte is rent Prydd pays.
    const create =
      this.cluster === 'devnet'
        ? (
            await devnet.bindings.createSubdomain(
              this.connection,
              domain,
              authority.publicKey,
              0,
            )
          ).flat()
        : await createSubdomain(
            this.connection,
            domain,
            authority.publicKey,
            0,
          );
    const handOver = transferInstruction(
      this.programId(),
      pubkey,
      new PublicKey(owner),
      authority.publicKey,
    );
    return this.send([...create, handOver]);
  }

  async release(name: string, currentOwner: string): Promise<string> {
    const authority = this.requireAuthority();
    const { pubkey, parent } = this.keyOf(name);
    if (!parent) throw new Error(`${name} has no parent domain`);

    // Back to the parent's owner, signed by the parent's owner, then closed,
    // so the name resolves to nothing rather than to Prydd.
    const takeBack = transferInstruction(
      this.programId(),
      pubkey,
      authority.publicKey,
      new PublicKey(currentOwner),
      undefined,
      parent,
      authority.publicKey,
    );
    const close = deleteInstruction(
      this.programId(),
      pubkey,
      authority.publicKey,
      authority.publicKey,
    );
    return this.send([takeBack, close]);
  }

  private async send(instructions: TransactionInstruction[]): Promise<string> {
    const authority = this.requireAuthority();
    const { blockhash, lastValidBlockHeight } =
      await this.connection.getLatestBlockhash(CONFIRM_COMMITMENT);
    const tx = new Transaction({
      feePayer: authority.publicKey,
      blockhash,
      lastValidBlockHeight,
    }).add(...instructions);
    tx.sign(authority);
    const signature = await this.connection.sendRawTransaction(tx.serialize());
    const result = await this.connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      CONFIRM_COMMITMENT,
    );
    if (result.value.err) {
      throw new Error(
        `names transaction ${signature} failed: ${JSON.stringify(result.value.err)}`,
      );
    }
    return signature;
  }

  private domainOf(name: string): string {
    return `${name}.${this.parent}`;
  }

  private keyOf(name: string): { pubkey: PublicKey; parent?: PublicKey } {
    const derive =
      this.cluster === 'devnet'
        ? devnet.utils.getDomainKeySync
        : getDomainKeySync;
    return derive(this.domainOf(name));
  }

  private programId(): PublicKey {
    return this.cluster === 'devnet'
      ? devnet.constants.NAME_PROGRAM_ID
      : NAME_PROGRAM_ID;
  }

  private requireAuthority(): Keypair {
    if (!this.authority)
      throw new Error('PRYDD_NAMES_AUTHORITY_SECRET_KEY is not set');
    return this.authority;
  }
}
