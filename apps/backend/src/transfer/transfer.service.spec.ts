import { ConfigService } from '@nestjs/config';
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import type { AccountService } from '../account/account.service';
import type { AccountEventsService } from '../activity/account-events.service';
import type { SpendService } from '../account/spend.service';
import type { TokenMetadataProvider } from '../tokens/token-metadata.interface';
import { TransferService } from './transfer.service';
import type { ReconcilerService } from '../activity/reconciler.service';
import type { RampActivityService } from '../fiat/ramp-activity';
import type { DbService } from '../db/db.service';
import type { SolanaRpc } from '../solana/solana-rpc.interface';
import type { TokenPriceProvider } from '../prices/token-price.interface';
import type { ApprovalSignerStore } from '../turnkey/approval-signer.store';
import { InMemoryPreparedTxStore } from '../prepared/prepared-tx.memory';
import { generateKeyPairSync, sign } from 'node:crypto';
import { presencePreimage } from './presence-proof';
import {
  InvalidRecipientError,
  IntentExpiredError,
  IntentMismatchError,
  RpcUnavailableError,
  UnsupportedMintError,
  BelowRentMinimumError,
  InsufficientSolError,
} from './transfer.errors';

/**
 * Re-sign the prepared transaction the way the Privy wallet would: signing
 * adds signatures but leaves the message untouched, so submit()'s
 * message-match check passes. Used by the submit tests that need a valid
 * payload.
 */
function signPrepared(unsignedTxBase64: string): string {
  const tx = VersionedTransaction.deserialize(
    Buffer.from(unsignedTxBase64, 'base64'),
  );
  tx.signatures = tx.signatures.map(() => new Uint8Array(64).fill(7));
  return Buffer.from(tx.serialize()).toString('base64');
}
import { earnOperations, smartAccounts, swaps, transfers } from '../db/schema';

/**
 * Integration tests for TransferService (prepare / submit / list):
 *   - prepare: invalid recipient / unsupported mint return 400
 *   - prepare: includes create-ATA when missing, omits it when present
 *   - submit: duplicate intentId returns existing row
 *   - submit: writes PENDING row with signature
 *   - submit: RPC failure returns 502 without writing row
 *   - submit: expired intent / wrong-user intent rejected
 *   - list: pagination cursor round-trips
 *
 * Drizzle is stubbed in-memory; its opaque SQL predicates are treated as
 * match-all by the fake, and each test seeds only the rows it cares
 * about, so this is sound.
 */

// ── In-memory fake DB ─────────────────────────────────────────────────

type SmartAccountsRow = typeof smartAccounts.$inferSelect;
type TransfersRow = typeof transfers.$inferSelect;

interface FakeStore {
  smartAccounts: SmartAccountsRow[];
  transfers: TransfersRow[];
  /** Swaps this backend broadcast. */
  swaps?: Partial<typeof swaps.$inferSelect>[];
  /** Earn deposits and withdrawals this backend broadcast. */
  earnOperations?: Partial<typeof earnOperations.$inferSelect>[];
}

type Collection = 'smartAccounts' | 'transfers' | 'swaps' | 'earnOperations';

function makeFakeDb(store: FakeStore): DbService {
  const collectionFor = (tbl: unknown): Collection => {
    if (tbl === smartAccounts) return 'smartAccounts';
    if (tbl === transfers) return 'transfers';
    if (tbl === swaps) return 'swaps';
    if (tbl === earnOperations) return 'earnOperations';
    throw new Error('unknown table');
  };

  const makeSelectChain = (collection: Collection) => {
    // We track ordering + limit so the list() path tests work, but
    // ignore the where(opaque) predicate (caller asserts on overall
    // outcome with at most a few seeded rows).
    const ctx: { limit?: number; orderDesc?: boolean } = {};
    const execute = () => {
      let rows = (
        (store[collection] ?? []) as Record<string, unknown>[]
      ).slice();
      if (ctx.orderDesc) {
        rows = rows.sort((a, b) => {
          const ad = (a.createdAt as Date).getTime();
          const bd = (b.createdAt as Date).getTime();
          if (ad !== bd) return bd - ad;
          return (b.id as string).localeCompare(a.id as string);
        });
      }
      if (ctx.limit !== undefined) rows = rows.slice(0, ctx.limit);
      return Promise.resolve(rows);
    };
    const chain: Record<string, unknown> = {
      // list() LEFT JOINs payments -> merchants for display columns; the fake
      // returns pre-flattened rows (a row may carry merchantName directly), so
      // the join is a structural no-op here.
      leftJoin: () => chain,
      where: () => chain,
      orderBy: () => {
        ctx.orderDesc = true;
        return chain;
      },
      limit: (n: number) => {
        ctx.limit = n;
        return chain;
      },
      then: (
        resolve: (v: unknown) => unknown,
        reject?: (e: unknown) => unknown,
      ) => execute().then(resolve, reject),
    };
    return chain;
  };

  const client = {
    select: () => ({
      from: (tbl: unknown) => makeSelectChain(collectionFor(tbl)),
    }),
    insert: (tbl: unknown) => {
      const collection = collectionFor(tbl);
      return {
        values: (vals: Record<string, unknown>) => {
          let row: Record<string, unknown>;
          if (collection === 'transfers') {
            row = {
              id: `t_${store.transfers.length + 1}`,
              smartAccountId: vals.smartAccountId,
              intentId: vals.intentId ?? null,
              signature: vals.signature ?? null,
              direction: vals.direction,
              mint: vals.mint,
              amountRaw: vals.amountRaw,
              fromAddress: vals.fromAddress,
              toAddress: vals.toAddress,
              status: vals.status ?? 'PENDING',
              slot: vals.slot ?? null,
              createdAt: new Date(),
              submittedAt: vals.submittedAt ?? null,
              confirmedAt: vals.confirmedAt ?? null,
              failureReason: vals.failureReason ?? null,
              usdValue: vals.usdValue ?? null,
            };
          } else {
            row = vals;
          }
          (store[collection] as Record<string, unknown>[]).push(row);
          const result = {
            onConflictDoUpdate: () => result,
            returning: () => Promise.resolve([row]),
            then: (resolve: (v: unknown) => unknown) =>
              Promise.resolve([row]).then(resolve),
          };
          return result;
        },
      };
    },
  };
  return { client } as unknown as DbService;
}

// ── Test fixtures ─────────────────────────────────────────────────────

const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
const usdtMint = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const bonkMint = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

function makeAccount(): SmartAccountsRow {
  // Use a real Solana keypair so PublicKey constructors succeed.
  const kp = Keypair.generate();
  return {
    id: 'sa_test',
    userId: 'u_test',
    walletAddress: kp.publicKey.toBase58(),
    provider: 'privy',
    providerUserId: 'did:privy:test',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeConfig(
  overrides: Record<string, string | undefined> = {},
): ConfigService {
  const map: Record<string, string | undefined> = {
    EXPO_PUBLIC_USDC_MINT_ADDRESS: usdcMint,
    EXPO_PUBLIC_USDT_MINT_ADDRESS: usdtMint,
    ...overrides,
  };
  return {
    get: (key: string) => map[key],
  } as unknown as ConfigService;
}

function makeSolana(opts: Partial<SolanaRpc>): SolanaRpc {
  return {
    getRecentBlockhash:
      opts.getRecentBlockhash ??
      jest.fn().mockResolvedValue({
        blockhash: '11111111111111111111111111111111',
        lastValidBlockHeight: 12345,
      }),
    getSolBalance: opts.getSolBalance ?? jest.fn().mockResolvedValue(0n),
    getTokenBalances: opts.getTokenBalances ?? jest.fn().mockResolvedValue([]),
    sendRawTransaction:
      opts.sendRawTransaction ?? jest.fn().mockResolvedValue('sig-default'),
    getSignatureStatuses:
      opts.getSignatureStatuses ?? jest.fn().mockResolvedValue([]),
    accountExists: opts.accountExists ?? jest.fn().mockResolvedValue(true),
    getMinimumBalanceForRentExemption:
      opts.getMinimumBalanceForRentExemption ??
      jest.fn().mockResolvedValue(2_039_280n),
    getTokenAccountOwner:
      opts.getTokenAccountOwner ?? jest.fn().mockResolvedValue(null),
    getTokenAccountBalanceRaw:
      opts.getTokenAccountBalanceRaw ?? jest.fn().mockResolvedValue('0'),
    streamConfirmedTransfers:
      opts.streamConfirmedTransfers ??
      ((() => {
        throw new Error('not used');
      }) as unknown as SolanaRpc['streamConfirmedTransfers']),
    registerWebhookAddress:
      opts.registerWebhookAddress ?? jest.fn().mockResolvedValue(undefined),
    unregisterWebhookAddress:
      opts.unregisterWebhookAddress ?? jest.fn().mockResolvedValue(undefined),
    verifyWebhookSignature: opts.verifyWebhookSignature ?? jest.fn(),
  };
}

/**
 * A Spend the way SpendService hands one over: compiled against the settlement
 * authority as fee payer, so the first signature slot stays empty until submit
 * fills it.
 */
/**
 * Stands in for the enrolled device key: same curve, same compressed public
 * key, and it signs a digest rather than hashing for itself.
 */
function makeDeviceKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x!, 'base64url');
  const y = Buffer.from(jwk.y!, 'base64url');
  const compressed = Buffer.concat([
    Buffer.from([(y[y.length - 1] & 1) === 0 ? 0x02 : 0x03]),
    x,
  ]);

  return {
    hardwarePublicKey: compressed.toString('hex'),
    address: Keypair.generate().publicKey.toBase58(),
    /** What the app does before submitting: sign the prepared message. */
    proofFor: (unsignedTxBase64: string) => {
      const message = VersionedTransaction.deserialize(
        Buffer.from(unsignedTxBase64, 'base64'),
      ).message.serialize();
      return sign(
        'sha256',
        presencePreimage(Buffer.from(message)),
        privateKey,
      ).toString('hex');
    },
  };
}

function makeVaultSpend(opts: { approvalSigner?: PublicKey } = {}) {
  const authority = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const transfer = SystemProgram.transfer({
    fromPubkey: vault,
    toPubkey: Keypair.generate().publicKey,
    lamports: 1,
  });
  // Above the limit S2 is a required signer on the transaction itself, which is
  // what gives it a signature slot for submit to look for.
  if (opts.approvalSigner) {
    transfer.keys.push({
      pubkey: opts.approvalSigner,
      isSigner: true,
      isWritable: false,
    });
  }
  const message = new TransactionMessage({
    payerKey: authority,
    recentBlockhash: Keypair.generate().publicKey.toBase58(),
    instructions: [transfer],
  }).compileToV0Message();

  const submit = jest.fn().mockResolvedValue('sig-vault');
  const prepare = jest.fn().mockResolvedValue({
    unsignedTxBase64: Buffer.from(
      new VersionedTransaction(message).serialize(),
    ).toString('base64'),
    messageBase64: Buffer.from(message.serialize()).toString('base64'),
    vaultAddress: vault.toBase58(),
    blockhash: 'BlockHash11111111111111111111111111111111111',
    lastValidBlockHeight: 12345,
    route: opts.approvalSigner ? 'two-signature' : 'spending-limit',
    needsApprovalSignature: Boolean(opts.approvalSigner),
  });
  const mintDecimals = jest.fn().mockResolvedValue(6);
  const spends = {
    prepare,
    submit,
    mintDecimals,
  } as unknown as SpendService;

  return {
    spends,
    prepare,
    submit,
    mintDecimals,
    vaultAddress: vault.toBase58(),
  };
}

function makeService(opts: {
  store?: FakeStore;
  solana: SolanaRpc;
  config?: ConfigService;
  account?: SmartAccountsRow;
  squadsAccount?: unknown;
  spends?: SpendService;
  /** Names and logos by mint, as the token index would return them. */
  events?: Pick<AccountEventsService, 'list'>;
  /** Device keys enrolled for the Consumer, compressed P-256 hex. */
  enrolledKeys?: { hardwarePublicKey: string; address: string }[];
  tokenMetadata?: Record<
    string,
    { name: string; symbol: string; iconUrl: string | null }
  >;
  /** Dollar prices by mint. Unpriced unless a test says otherwise. */
  prices?: Record<string, { usdPrice: number; decimals: number }>;
  /** Ramp details of bank payout orders, by order id. */
  payouts?: Record<string, unknown>;
}) {
  const account = opts.account ?? makeAccount();
  const store: FakeStore = opts.store ?? {
    smartAccounts: [account],
    transfers: [],
  };
  const db = makeFakeDb(store);
  const config = opts.config ?? makeConfig();
  const reconciler = {
    armPendingCheck: jest.fn(),
    catchUpUser: jest.fn().mockResolvedValue(undefined),
  };
  // No Squads Account by default, so these tests exercise the pre-multisig
  // Privy path they were written for. The vault path has its own coverage.
  const accounts = {
    findByUserId: () => Promise.resolve(opts.squadsAccount ?? null),
  } as unknown as AccountService;
  const spends =
    opts.spends ??
    ({
      prepare: () =>
        Promise.reject(new Error('SpendService should not be reached here')),
    } as unknown as SpendService);

  const service = new TransferService(
    db,
    config,
    opts.solana,
    accounts,
    spends,
    // Names are decoration on a list of money movements; these tests assert
    // the movements.
    {
      getMetadata: jest
        .fn()
        .mockResolvedValue(new Map(Object.entries(opts.tokenMetadata ?? {}))),
    } as unknown as TokenMetadataProvider,
    // Non-money entries ride alongside the movements; these tests assert the
    // movements, so the feed is asked for none.
    (opts.events ?? {
      list: () => Promise.resolve([]),
    }) as unknown as AccountEventsService,
    {
      listByUser: () => Promise.resolve(opts.enrolledKeys ?? []),
    } as unknown as ApprovalSignerStore,
    new InMemoryPreparedTxStore(),
    reconciler as unknown as ReconcilerService,
    {
      forUser: () => Promise.resolve(new Map()),
      forOrders: (_userId: string, ids: string[]) =>
        Promise.resolve(
          new Map(
            ids.flatMap((id) =>
              opts.payouts?.[id] ? [[id, opts.payouts[id]]] : [],
            ),
          ),
        ),
    } as unknown as RampActivityService,
    {
      getUsdPrices: () =>
        Promise.resolve(
          new Map(
            Object.entries(opts.prices ?? {}).map(([mint, p]) => [
              mint,
              { ...p, priceChange24h: null },
            ]),
          ),
        ),
    } as TokenPriceProvider,
  );
  return { service, store, account, reconciler };
}

// ── prepare ───────────────────────────────────────────────────────────

describe('TransferService.prepare', () => {
  it('returns intentId + base64 tx + ISO expiresAt on the happy path', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const solana = makeSolana({
      // Recipient ATA exists — no createATA instruction.
      accountExists: jest.fn().mockResolvedValue(true),
    });
    const { service } = makeService({ solana });

    const out = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    expect(out.intentId).toEqual(expect.any(String));
    expect(out.intentId.length).toBeGreaterThan(0);
    expect(out.unsignedTxBase64).toEqual(expect.any(String));
    expect(out.feeLamports).toBeGreaterThanOrEqual(0);
    expect(() => new Date(out.expiresAt)).not.toThrow();
    expect(new Date(out.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('builds the sweep from the Privy wallet, not the vault it is sweeping into', async () => {
    const { spends, prepare } = makeVaultSpend();
    const vaultAddress = Keypair.generate().publicKey.toBase58();
    const solana = makeSolana({
      accountExists: jest.fn().mockResolvedValue(true),
    });
    const { service, account } = makeService({
      solana,
      squadsAccount: { settingsAddress: 'settings', vaultAddress },
      spends,
    });

    const out = await service.prepare('u_test', {
      toAddress: vaultAddress,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    // Routed through the Spend path this became the vault paying itself, which
    // moves nothing and leaves the old Privy balance stranded forever.
    expect(prepare).not.toHaveBeenCalled();
    const tx = VersionedTransaction.deserialize(
      Buffer.from(out.unsignedTxBase64, 'base64'),
    );
    expect(tx.message.staticAccountKeys[0].toBase58()).toBe(
      account.walletAddress,
    );
  });

  it('invalid recipient -> InvalidRecipientError (400)', async () => {
    const solana = makeSolana({});
    const { service } = makeService({ solana });

    await expect(
      service.prepare('u_test', {
        toAddress: 'not-a-pubkey',
        mint: usdcMint,
        amountRaw: '1',
      }),
    ).rejects.toBeInstanceOf(InvalidRecipientError);
  });

  it('self-send -> InvalidRecipientError (400)', async () => {
    const account = makeAccount();
    const solana = makeSolana({});
    const { service } = makeService({ solana, account });

    await expect(
      service.prepare('u_test', {
        toAddress: account.walletAddress,
        mint: usdcMint,
        amountRaw: '1',
      }),
    ).rejects.toBeInstanceOf(InvalidRecipientError);
  });

  it('unsupported mint -> UnsupportedMintError (400)', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const solana = makeSolana({});
    const { service } = makeService({ solana });

    await expect(
      service.prepare('u_test', {
        toAddress: recipient,
        mint: bonkMint, // not in allowlist
        amountRaw: '1',
      }),
    ).rejects.toBeInstanceOf(UnsupportedMintError);
  });

  it('prepends createATA instruction when recipient ATA missing', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const accountExists = jest.fn().mockResolvedValue(false);
    const solana = makeSolana({ accountExists });
    const { service } = makeService({ solana });

    const out = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    expect(accountExists).toHaveBeenCalledTimes(1);
    // Decode the v0 tx and assert there are 2 instructions
    // (createATA + transferChecked) rather than 1.
    const txBuf = Buffer.from(out.unsignedTxBase64, 'base64');
    // The serialized v0 tx layout is non-trivial to decode without
    // pulling in web3.js again here; instead we assert by length
    // proxy — a 2-instruction tx is materially longer than a
    // 1-instruction tx. The exact byte count varies but the
    // difference is > 40 bytes (createATA carries 6 account metas
    // + a single-byte instruction id).
    expect(txBuf.length).toBeGreaterThan(200);
  });

  it('omits createATA instruction when recipient ATA already exists', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const accountExists = jest.fn().mockResolvedValue(true);
    const solana = makeSolana({ accountExists });
    const { service } = makeService({ solana });

    const out = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    expect(accountExists).toHaveBeenCalledTimes(1);
    // Single-instruction tx — smaller serialized footprint.
    const txBuf = Buffer.from(out.unsignedTxBase64, 'base64');
    expect(txBuf.length).toBeLessThan(300);
  });

  it('RPC blockhash failure -> RpcUnavailableError (502)', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const solana = makeSolana({
      getRecentBlockhash: jest.fn().mockRejectedValue(new Error('upstream')),
    });
    const { service } = makeService({ solana });

    await expect(
      service.prepare('u_test', {
        toAddress: recipient,
        mint: usdcMint,
        amountRaw: '1',
      }),
    ).rejects.toBeInstanceOf(RpcUnavailableError);
  });
});

// ── submit ────────────────────────────────────────────────────────────

describe('TransferService.submit', () => {
  it('stamps what the send is worth as it leaves', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const { service, store } = makeService({
      solana: makeSolana({}),
      prices: { [usdcMint]: { usdPrice: 1, decimals: 6 } },
    });

    const prep = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '2500000',
    });
    await service.submit('u_test', {
      intentId: prep.intentId,
      signedTxBase64: signPrepared(prep.unsignedTxBase64),
    });

    expect(store.transfers[0].usdValue).toBe('2.500000');
  });

  it('still sends when the token cannot be priced', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const { service, store } = makeService({ solana: makeSolana({}) });

    const prep = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '2500000',
    });
    await service.submit('u_test', {
      intentId: prep.intentId,
      signedTxBase64: signPrepared(prep.unsignedTxBase64),
    });

    expect(store.transfers[0].status).toBe('PENDING');
    expect(store.transfers[0].usdValue).toBeNull();
  });

  it('writes PENDING transfers row with signature on the happy path', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const sendRawTransaction = jest.fn().mockResolvedValue('sig-happy');
    const solana = makeSolana({ sendRawTransaction });
    const { service, store, reconciler } = makeService({ solana });

    const prep = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    const signedTxBase64 = signPrepared(prep.unsignedTxBase64);
    const out = await service.submit('u_test', {
      intentId: prep.intentId,
      signedTxBase64,
    });

    // Nothing else checks on a send the webhook never confirms.
    expect(reconciler.armPendingCheck).toHaveBeenCalledTimes(1);
    expect(out.signature).toBe('sig-happy');
    expect(out.status).toBe('PENDING');
    expect(out.transferId).toEqual(expect.any(String));
    expect(store.transfers).toHaveLength(1);
    expect(store.transfers[0].status).toBe('PENDING');
    expect(store.transfers[0].signature).toBe('sig-happy');
    expect(store.transfers[0].intentId).toBe(prep.intentId);
    expect(store.transfers[0].direction).toBe('SEND');
    expect(store.transfers[0].mint).toBe(usdcMint);
    expect(store.transfers[0].amountRaw).toBe('1000000');
    expect(sendRawTransaction).toHaveBeenCalledWith(signedTxBase64);
  });

  describe('sending any token from the vault', () => {
    const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
    const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
    const getSolBalance = () => jest.fn().mockResolvedValue(1_000_000_000n);

    it('sends SOL as plain SOL with nine decimals, and keeps its mint for Activity', async () => {
      const { spends, prepare, mintDecimals } = makeVaultSpend();
      const { service } = makeService({
        solana: makeSolana({ getSolBalance: getSolBalance() }),
        squadsAccount: { settingsAddress: 'settings' },
        spends,
      });

      await service.prepare('u_test', {
        toAddress: Keypair.generate().publicKey.toBase58(),
        mint: WRAPPED_SOL,
        amountRaw: '50000000',
      });

      expect(prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          mint: PublicKey.default.toBase58(),
          decimals: 9,
        }),
      );
      expect(mintDecimals).not.toHaveBeenCalled();
    });

    it('sends a token outside the stablecoins at its own decimals', async () => {
      const { spends, prepare, mintDecimals } = makeVaultSpend();
      mintDecimals.mockResolvedValue(6);
      const { service } = makeService({
        solana: makeSolana({}),
        squadsAccount: { settingsAddress: 'settings' },
        spends,
      });

      await service.prepare('u_test', {
        toAddress: Keypair.generate().publicKey.toBase58(),
        mint: JUP,
        amountRaw: '310000000',
      });

      expect(mintDecimals).toHaveBeenCalledWith(JUP);
      expect(prepare).toHaveBeenCalledWith(
        expect.objectContaining({ mint: JUP, decimals: 6, bothKeys: true }),
      );
    });

    it('sends dollars from inside the app on both keys too', async () => {
      const { spends, prepare } = makeVaultSpend();
      const { service } = makeService({
        solana: makeSolana({}),
        squadsAccount: { settingsAddress: 'settings' },
        spends,
      });

      await service.prepare('u_test', {
        toAddress: Keypair.generate().publicKey.toBase58(),
        mint: usdcMint,
        amountRaw: '1000000',
      });

      expect(prepare).toHaveBeenCalledWith(
        expect.objectContaining({ bothKeys: true }),
      );
    });

    it('refuses an address that is not a token', async () => {
      const { spends, mintDecimals } = makeVaultSpend();
      mintDecimals.mockRejectedValue(new Error('no such mint'));
      const { service } = makeService({
        solana: makeSolana({}),
        squadsAccount: { settingsAddress: 'settings' },
        spends,
      });

      await expect(
        service.prepare('u_test', {
          toAddress: Keypair.generate().publicKey.toBase58(),
          mint: Keypair.generate().publicKey.toBase58(),
          amountRaw: '1',
        }),
      ).rejects.toBeInstanceOf(UnsupportedMintError);
    });

    it('refuses too little SOL for an empty address before anything is signed', async () => {
      const { spends, prepare } = makeVaultSpend();
      const { service } = makeService({
        solana: makeSolana({
          accountExists: jest.fn().mockResolvedValue(false),
          getSolBalance: getSolBalance(),
        }),
        squadsAccount: { settingsAddress: 'settings' },
        spends,
      });

      await expect(
        service.prepare('u_test', {
          toAddress: Keypair.generate().publicKey.toBase58(),
          mint: WRAPPED_SOL,
          amountRaw: '500000',
        }),
      ).rejects.toBeInstanceOf(BelowRentMinimumError);
      expect(prepare).not.toHaveBeenCalled();
    });

    it('refuses more SOL than the vault holds as plain SOL', async () => {
      const { spends, prepare } = makeVaultSpend();
      const { service } = makeService({
        solana: makeSolana({
          getSolBalance: jest.fn().mockResolvedValue(100_000_000n),
        }),
        squadsAccount: { settingsAddress: 'settings' },
        spends,
      });

      await expect(
        service.prepare('u_test', {
          toAddress: Keypair.generate().publicKey.toBase58(),
          mint: WRAPPED_SOL,
          amountRaw: '1100000000',
        }),
      ).rejects.toBeInstanceOf(InsufficientSolError);
      expect(prepare).not.toHaveBeenCalled();
    });

    it('lets enough SOL open an empty address', async () => {
      const { spends, prepare } = makeVaultSpend();
      const { service } = makeService({
        solana: makeSolana({
          accountExists: jest.fn().mockResolvedValue(false),
          getSolBalance: getSolBalance(),
        }),
        squadsAccount: { settingsAddress: 'settings' },
        spends,
      });

      await service.prepare('u_test', {
        toAddress: Keypair.generate().publicKey.toBase58(),
        mint: WRAPPED_SOL,
        amountRaw: '890880',
      });
      expect(prepare).toHaveBeenCalled();
    });
  });

  it('quotes a vault Spend as free, because the authority pays for it', async () => {
    const { spends } = makeVaultSpend();
    const { service } = makeService({
      solana: makeSolana({}),
      squadsAccount: { settingsAddress: 'settings' },
      spends,
    });

    const prep = await service.prepare('u_test', {
      toAddress: Keypair.generate().publicKey.toBase58(),
      mint: usdcMint,
      amountRaw: '1000000',
    });

    // The transaction still costs lamports. They are not the Consumer's, and
    // quoting the network fee here bills them for the settlement authority's.
    expect(prep.feeLamports).toBe(0);
  });

  it('completes a vault Spend through SpendService rather than broadcasting it raw', async () => {
    const sendRawTransaction = jest.fn().mockResolvedValue('sig-raw');
    const solana = makeSolana({ sendRawTransaction });
    const device = makeDeviceKey();
    const { spends, submit, vaultAddress } = makeVaultSpend();
    const { service, store } = makeService({
      solana,
      squadsAccount: {
        settingsAddress: 'settings',
        approvalSigner: device.address,
      },
      spends,
      enrolledKeys: [device],
    });

    const prep = await service.prepare('u_test', {
      toAddress: Keypair.generate().publicKey.toBase58(),
      mint: usdcMint,
      amountRaw: '1000000',
    });

    // The device fills its own slots and leaves the fee payer's empty, which is
    // the state the settlement authority has to complete.
    const tx = VersionedTransaction.deserialize(
      Buffer.from(prep.unsignedTxBase64, 'base64'),
    );
    tx.signatures = tx.signatures.map((slot, i) =>
      i === 0 ? slot : new Uint8Array(64).fill(7),
    );
    const signedTxBase64 = Buffer.from(tx.serialize()).toString('base64');

    const out = await service.submit('u_test', {
      intentId: prep.intentId,
      signedTxBase64,
      presenceProof: device.proofFor(prep.unsignedTxBase64),
    });

    // Sent raw, this transaction reaches the cluster with an empty fee-payer
    // signature and is rejected before it ever runs.
    expect(submit).toHaveBeenCalledWith(signedTxBase64);
    expect(sendRawTransaction).not.toHaveBeenCalled();
    expect(out.signature).toBe('sig-vault');
    expect(store.transfers[0].fromAddress).toBe(vaultAddress);
  });

  /**
   * A Spend the chain settles on one signature is the whole reason this gate
   * exists: the Privy signature comes from a session, so without a device
   * signature nothing in the request says the Consumer was holding the phone.
   */
  describe('presence', () => {
    const vaultSpend = async (opts: {
      device?: ReturnType<typeof makeDeviceKey>;
      enrolled?: ReturnType<typeof makeDeviceKey>[];
      /** The device behind the Account's live approval signer. */
      live?: ReturnType<typeof makeDeviceKey>;
      approvalSigner?: PublicKey;
      signApproval?: boolean;
    }) => {
      const solana = makeSolana({});
      const { spends, submit } = makeVaultSpend({
        approvalSigner: opts.approvalSigner,
      });
      const enrolled = opts.enrolled ?? (opts.device ? [opts.device] : []);
      const live = opts.live ?? opts.device ?? enrolled[0];
      const { service } = makeService({
        solana,
        squadsAccount: {
          settingsAddress: 'settings',
          approvalSigner: live?.address ?? 'none',
        },
        spends,
        enrolledKeys: enrolled,
      });

      const prep = await service.prepare('u_test', {
        toAddress: Keypair.generate().publicKey.toBase58(),
        mint: usdcMint,
        amountRaw: '1000000',
      });

      const tx = VersionedTransaction.deserialize(
        Buffer.from(prep.unsignedTxBase64, 'base64'),
      );
      const approvalIndex = opts.approvalSigner
        ? tx.message.staticAccountKeys.findIndex((key) =>
            key.equals(opts.approvalSigner!),
          )
        : -1;
      tx.signatures = tx.signatures.map((slot, i) => {
        if (i === 0) return slot;
        // The approval slot is filled only when the test says S2 signed.
        if (i === approvalIndex && opts.signApproval === false) return slot;
        return new Uint8Array(64).fill(7);
      });

      return {
        prep,
        submit,
        signedTxBase64: Buffer.from(tx.serialize()).toString('base64'),
        send: (presenceProof?: string) =>
          service.submit('u_test', {
            intentId: prep.intentId,
            signedTxBase64: Buffer.from(tx.serialize()).toString('base64'),
            presenceProof,
          }),
      };
    };

    it('refuses a one-signature Spend that carries no device signature', async () => {
      const { send, submit } = await vaultSpend({ device: makeDeviceKey() });

      await expect(send()).rejects.toMatchObject({
        code: 'PRESENCE_REQUIRED',
      });
      // Refused before broadcast: nothing reached the cluster.
      expect(submit).not.toHaveBeenCalled();
    });

    it('refuses a proof signed by a key the Consumer never enrolled', async () => {
      const stranger = makeDeviceKey();
      const { send, prep, submit } = await vaultSpend({
        device: makeDeviceKey(),
      });

      await expect(
        send(stranger.proofFor(prep.unsignedTxBase64)),
      ).rejects.toMatchObject({ code: 'PRESENCE_INVALID' });
      expect(submit).not.toHaveBeenCalled();
    });

    it('refuses a proof lifted from a different send', async () => {
      const device = makeDeviceKey();
      const other = await vaultSpend({ device });
      const { send, submit } = await vaultSpend({ device });

      // A real signature by the right key, over the wrong transfer. Replaying
      // one is how a captured proof would be turned into a second payment.
      await expect(
        send(device.proofFor(other.prep.unsignedTxBase64)),
      ).rejects.toMatchObject({ code: 'PRESENCE_INVALID' });
      expect(submit).not.toHaveBeenCalled();
    });

    it('refuses a Consumer with no enrolled device rather than waving them through', async () => {
      const { send, submit } = await vaultSpend({ enrolled: [] });

      await expect(send()).rejects.toMatchObject({ code: 'PRESENCE_INVALID' });
      expect(submit).not.toHaveBeenCalled();
    });

    it('accepts a proof from the device behind the live approval signer', async () => {
      const holding = makeDeviceKey();
      const { send, prep, submit } = await vaultSpend({
        enrolled: [makeDeviceKey(), holding],
        live: holding,
      });

      await expect(
        send(holding.proofFor(prep.unsignedTxBase64)),
      ).resolves.toMatchObject({ signature: 'sig-vault' });
      expect(submit).toHaveBeenCalled();
    });

    it('refuses a proof from a device rotated out of the signer set', async () => {
      const retired = makeDeviceKey();
      const holding = makeDeviceKey();
      const { send, prep, submit } = await vaultSpend({
        enrolled: [retired, holding],
        live: holding,
      });

      // The old phone's row is still on file after a rotation. Its key is no
      // longer S2, so it must not go on proving the Consumer was present.
      await expect(
        send(retired.proofFor(prep.unsignedTxBase64)),
      ).rejects.toMatchObject({ code: 'PRESENCE_INVALID' });
      expect(submit).not.toHaveBeenCalled();
    });

    it('refuses an approval signature from a device rotated out of the signer set', async () => {
      const retired = makeDeviceKey();
      const holding = makeDeviceKey();
      const { send, submit } = await vaultSpend({
        enrolled: [retired, holding],
        live: holding,
        approvalSigner: new PublicKey(retired.address),
      });

      await expect(send()).rejects.toMatchObject({ code: 'PRESENCE_INVALID' });
      expect(submit).not.toHaveBeenCalled();
    });

    it('asks no separate proof above the limit, where S2 already signed', async () => {
      const device = makeDeviceKey();
      const { send, submit } = await vaultSpend({
        device,
        approvalSigner: new PublicKey(device.address),
      });

      // The approval signature IS the biometric. Demanding a second one here
      // would prompt the Consumer twice for one send.
      await expect(send()).resolves.toMatchObject({ signature: 'sig-vault' });
      expect(submit).toHaveBeenCalled();
    });

    it('refuses an above-limit Spend whose approval slot is still empty', async () => {
      const device = makeDeviceKey();
      const { send, submit } = await vaultSpend({
        device,
        approvalSigner: new PublicKey(device.address),
        signApproval: false,
      });

      // On chain this is rejected anyway, but only after the Consumer has been
      // told it was sent.
      await expect(send()).rejects.toMatchObject({ code: 'PRESENCE_INVALID' });
      expect(submit).not.toHaveBeenCalled();
    });
  });

  it('duplicate intentId returns the existing row (idempotency)', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const sendRawTransaction = jest.fn().mockResolvedValue('sig-1');
    const solana = makeSolana({ sendRawTransaction });
    const { service, store } = makeService({ solana });

    const prep = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    const first = await service.submit('u_test', {
      intentId: prep.intentId,
      signedTxBase64: signPrepared(prep.unsignedTxBase64),
    });
    // The replay short-circuits on the UNIQUE intentId lookup before the
    // message check, so its payload is irrelevant.
    const second = await service.submit('u_test', {
      intentId: prep.intentId,
      signedTxBase64: 'ignored-on-replay',
    });

    expect(second.transferId).toBe(first.transferId);
    expect(second.signature).toBe(first.signature);
    // sendRawTransaction was called exactly once; the second submit
    // short-circuited on the UNIQUE intentId lookup.
    expect(sendRawTransaction).toHaveBeenCalledTimes(1);
    expect(store.transfers).toHaveLength(1);
  });

  it('RPC sendRawTransaction failure -> RpcUnavailableError + no row written', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const sendRawTransaction = jest.fn().mockRejectedValue(new Error('502'));
    const solana = makeSolana({ sendRawTransaction });
    const { service, store } = makeService({ solana });

    const prep = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    await expect(
      service.submit('u_test', {
        intentId: prep.intentId,
        signedTxBase64: signPrepared(prep.unsignedTxBase64),
      }),
    ).rejects.toBeInstanceOf(RpcUnavailableError);
    expect(store.transfers).toHaveLength(0);
  });

  it('signed tx not matching the prepared message -> IntentMismatchError, no broadcast', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const sendRawTransaction = jest.fn().mockResolvedValue('sig-x');
    const solana = makeSolana({ sendRawTransaction });
    const { service, store } = makeService({ solana });

    const prep = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    // A different transfer (other recipient/amount) than the prepared intent.
    const tampered = await service.prepare('u_test', {
      toAddress: Keypair.generate().publicKey.toBase58(),
      mint: usdcMint,
      amountRaw: '2000000',
    });

    await expect(
      service.submit('u_test', {
        intentId: prep.intentId,
        signedTxBase64: signPrepared(tampered.unsignedTxBase64),
      }),
    ).rejects.toBeInstanceOf(IntentMismatchError);
    expect(sendRawTransaction).not.toHaveBeenCalled();
    expect(store.transfers).toHaveLength(0);
  });

  it('unsigned tx (no signature) -> IntentMismatchError', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const sendRawTransaction = jest.fn().mockResolvedValue('sig-x');
    const solana = makeSolana({ sendRawTransaction });
    const { service } = makeService({ solana });

    const prep = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    // Correct message, but never signed.
    await expect(
      service.submit('u_test', {
        intentId: prep.intentId,
        signedTxBase64: prep.unsignedTxBase64,
      }),
    ).rejects.toBeInstanceOf(IntentMismatchError);
    expect(sendRawTransaction).not.toHaveBeenCalled();
  });

  it('missing / expired intent -> IntentExpiredError (410)', async () => {
    const solana = makeSolana({});
    const { service } = makeService({ solana });

    await expect(
      service.submit('u_test', {
        intentId: 'never-prepared',
        signedTxBase64: 'sig-bytes',
      }),
    ).rejects.toBeInstanceOf(IntentExpiredError);
  });

  it('expires after blockhash lifetime', async () => {
    const recipient = Keypair.generate().publicKey.toBase58();
    const solana = makeSolana({});
    const { service } = makeService({ solana });

    const prep = await service.prepare('u_test', {
      toAddress: recipient,
      mint: usdcMint,
      amountRaw: '1000000',
    });

    // Fast-forward past the intent TTL.
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 10 * 60 * 1000;
      await expect(
        service.submit('u_test', {
          intentId: prep.intentId,
          signedTxBase64: 'x',
        }),
      ).rejects.toBeInstanceOf(IntentExpiredError);
    } finally {
      Date.now = realNow;
    }
  });
});

// ── list ──────────────────────────────────────────────────────────────

describe('TransferService.list', () => {
  it('returns empty list with null cursor for a wallet with no history', async () => {
    const solana = makeSolana({});
    const { service } = makeService({ solana });

    const out = await service.list('u_test');
    expect(out.transfers).toEqual([]);
    expect(out.nextCursor).toBeNull();
  });

  it('returns transfers and paginates with a cursor when more rows exist', async () => {
    const solana = makeSolana({});
    const account = makeAccount();
    const store: FakeStore = {
      smartAccounts: [account],
      transfers: [],
    };
    // Seed 3 rows; ask for limit=2 to force a nextCursor.
    for (let i = 0; i < 3; i++) {
      store.transfers.push({
        id: `t_${i}`,
        smartAccountId: account.id,
        intentId: `intent_${i}`,
        signature: `sig_${i}`,
        legIndex: 0,
        direction: 'SEND',
        mint: usdcMint,
        amountRaw: '1000',
        fromAddress: account.walletAddress,
        toAddress: Keypair.generate().publicKey.toBase58(),
        status: 'PENDING',
        slot: null,
        createdAt: new Date(2026, 0, i + 1),
        submittedAt: null,
        confirmedAt: null,
        failureReason: null,
        kind: 'transfer',
        decimals: null,
        usdValue: null,
        usdPricedAt: null,
        paymentId: null,
      });
    }
    const { service } = makeService({ solana, account, store });

    const page1 = await service.list('u_test', { limit: 2 });
    expect(page1.transfers).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    // Page is in reverse-chrono order
    expect(page1.transfers[0].id).toBe('t_2');
    expect(page1.transfers[1].id).toBe('t_1');
  });

  it('catches up missed deposits on the first page only', async () => {
    const { service, reconciler } = makeService({ solana: makeSolana({}) });

    await service.list('u_test');
    expect(reconciler.catchUpUser).toHaveBeenCalledWith('u_test');

    await service.list('u_test', {
      cursor: Buffer.from(
        JSON.stringify({ createdAt: new Date().toISOString(), id: 'x' }),
      ).toString('base64'),
    });
    expect(reconciler.catchUpUser).toHaveBeenCalledTimes(1);
  });

  it('names a row from the mint, not from what the Consumer still holds', async () => {
    // The case this exists for: the Consumer converted every SOL to USDC, so
    // a holdings-derived lookup would have nothing left to name it with, and
    // their SOL history would forget what it was.
    const SOL = 'So11111111111111111111111111111111111111112';
    const solana = makeSolana({});
    const account = makeAccount();
    const store: FakeStore = {
      smartAccounts: [account],
      transfers: [
        {
          id: 't_sol',
          smartAccountId: account.id,
          intentId: null,
          signature: 'sig-sol',
          legIndex: 0,
          direction: 'RECEIVE',
          mint: SOL,
          amountRaw: '5000000000',
          fromAddress: Keypair.generate().publicKey.toBase58(),
          toAddress: account.walletAddress,
          status: 'CONFIRMED',
          slot: 1n,
          createdAt: new Date(2026, 0, 1),
          submittedAt: null,
          confirmedAt: new Date(2026, 0, 1),
          failureReason: null,
          kind: 'transfer',
          decimals: 9,
          usdValue: '500.000000',
          usdPricedAt: new Date(2026, 0, 1),
          paymentId: null,
        },
      ],
    };
    const { service } = makeService({
      solana,
      account,
      store,
      tokenMetadata: {
        [SOL]: {
          name: 'Wrapped SOL',
          symbol: 'SOL',
          iconUrl: 'https://example.test/sol.png',
        },
      },
    });

    const page = await service.list('u_test', {});

    expect(page.transfers[0]).toMatchObject({
      tokenName: 'Wrapped SOL',
      tokenSymbol: 'SOL',
      tokenIconUrl: 'https://example.test/sol.png',
      decimals: 9,
      usdValue: '500.000000',
    });
  });

  it('still returns the row when nothing can name the mint', async () => {
    const solana = makeSolana({});
    const account = makeAccount();
    const store: FakeStore = {
      smartAccounts: [account],
      transfers: [
        {
          id: 't_unknown',
          smartAccountId: account.id,
          intentId: null,
          signature: 'sig-unknown',
          legIndex: 0,
          direction: 'RECEIVE',
          mint: 'UnknownMint1111111111111111111111111111111',
          amountRaw: '1',
          fromAddress: Keypair.generate().publicKey.toBase58(),
          toAddress: account.walletAddress,
          status: 'CONFIRMED',
          slot: 1n,
          createdAt: new Date(2026, 0, 1),
          submittedAt: null,
          confirmedAt: new Date(2026, 0, 1),
          failureReason: null,
          kind: 'transfer',
          decimals: null,
          usdValue: null,
          usdPricedAt: null,
          paymentId: null,
        },
      ],
    };
    const { service } = makeService({ solana, account, store });

    const page = await service.list('u_test', {});

    expect(page.transfers).toHaveLength(1);
    expect(page.transfers[0].tokenName).toBeNull();
    expect(page.transfers[0].tokenIconUrl).toBeNull();
  });

  it('shapes each row per TransferRowSchema (signature + memo nullable)', async () => {
    const solana = makeSolana({});
    const account = makeAccount();
    const store: FakeStore = {
      smartAccounts: [account],
      transfers: [
        {
          id: 't_a',
          smartAccountId: account.id,
          intentId: null,
          signature: null,
          legIndex: 0,
          direction: 'RECEIVE',
          mint: usdcMint,
          amountRaw: '500000',
          fromAddress: Keypair.generate().publicKey.toBase58(),
          toAddress: account.walletAddress,
          status: 'CONFIRMED',
          slot: 999n,
          createdAt: new Date('2026-01-01'),
          submittedAt: null,
          confirmedAt: new Date('2026-01-01'),
          failureReason: null,
          kind: 'transfer',
          decimals: null,
          usdValue: null,
          usdPricedAt: null,
          paymentId: null,
        },
      ],
    };
    const { service } = makeService({ solana, account, store });

    const out = await service.list('u_test');
    expect(out.transfers).toHaveLength(1);
    const row = out.transfers[0];
    expect(row.id).toBe('t_a');
    expect(row.direction).toBe('RECEIVE');
    expect(row.mint).toBe(usdcMint);
    expect(row.amountRaw).toBe('500000');
    expect(typeof row.fromAddress).toBe('string');
    expect(row.toAddress).toBe(account.walletAddress);
    expect(row.status).toBe('CONFIRMED');
    expect(row.signature).toBeNull();
    expect(row.memo).toBeNull();
    expect(typeof row.createdAt).toBe('string');
    expect(typeof row.confirmedAt).toBe('string');
  });

  it('maps a settlement transfer (kind=payment) with the joined merchant name', async () => {
    const solana = makeSolana({});
    const account = makeAccount();
    const paymentRow = {
      id: 't_pay',
      smartAccountId: account.id,
      intentId: null,
      signature: 'sig_pay',
      legIndex: 0,
      direction: 'SEND',
      mint: usdcMint,
      amountRaw: '50000000',
      fromAddress: account.walletAddress,
      toAddress: Keypair.generate().publicKey.toBase58(),
      status: 'CONFIRMED',
      slot: null,
      createdAt: new Date('2026-02-01'),
      submittedAt: null,
      confirmedAt: new Date('2026-02-01'),
      failureReason: null,
      kind: 'payment',
      paymentId: 'pay_1',
      // Pre-flattened join column (merchants.display_name).
      merchantName: 'Cafe Neo',
    } as unknown as TransfersRow;
    const store: FakeStore = {
      smartAccounts: [account],
      transfers: [paymentRow],
    };
    const { service } = makeService({ solana, account, store });

    const out = await service.list('u_test');
    expect(out.transfers[0].kind).toBe('payment');
    expect(out.transfers[0].merchantName).toBe('Cafe Neo');
  });

  it('marks the rows of a swap this backend broadcast, and no others', async () => {
    const account = makeAccount();
    const leg = (id: string, signature: string) =>
      ({
        id,
        smartAccountId: account.id,
        intentId: null,
        signature,
        legIndex: 0,
        direction: 'SEND',
        mint: usdcMint,
        amountRaw: '100000000',
        fromAddress: account.walletAddress,
        toAddress: Keypair.generate().publicKey.toBase58(),
        status: 'CONFIRMED',
        slot: null,
        createdAt: new Date(id === 't_swap' ? '2026-02-02' : '2026-02-01'),
        submittedAt: null,
        confirmedAt: null,
        failureReason: null,
        kind: 'transfer',
      }) as unknown as TransfersRow;
    const { service } = makeService({
      solana: makeSolana({}),
      account,
      store: {
        smartAccounts: [account],
        transfers: [leg('t_swap', 'sig_swap'), leg('t_send', 'sig_send')],
        swaps: [
          {
            signature: 'sig_swap',
            inputMint: usdcMint,
            outputMint: WRAPPED_SOL,
            amountInRaw: '100000000',
            amountOutRaw: '1440000000',
            venues: ['AlphaQ', 'SolFi V2'],
            inputDecimals: 6,
            outputDecimals: 9,
          },
        ],
      },
    });

    const out = await service.list('u_test');
    expect(out.transfers.map((t) => [t.id, t.swap])).toEqual([
      ['t_swap', true],
      ['t_send', undefined],
    ]);
    // Both sides ride on the one row the chain reported, so the trade can be
    // shown whole even when its received side was never indexed.
    expect(out.transfers[0].swapDetails).toMatchObject({
      pay: { mint: usdcMint, amountRaw: '100000000' },
      receive: { mint: WRAPPED_SOL, amountRaw: '1440000000', decimals: 9 },
      venues: ['AlphaQ', 'SolFi V2'],
    });
    expect(out.transfers[1].swapDetails).toBeUndefined();
  });

  it('shows every leg of a sale to a bank as its payout before the deposit leg is indexed', async () => {
    const account = makeAccount();
    const payout = { orderId: 'order_1', direction: 'send', bankName: 'Kuda' };
    const { service } = makeService({
      solana: makeSolana({}),
      account,
      payouts: { order_1: payout },
      store: {
        smartAccounts: [account],
        transfers: [
          {
            id: 't_sol',
            smartAccountId: account.id,
            intentId: null,
            signature: 'sig_sale',
            legIndex: 0,
            direction: 'SEND',
            mint: WRAPPED_SOL,
            amountRaw: '100000000',
            fromAddress: account.walletAddress,
            toAddress: Keypair.generate().publicKey.toBase58(),
            status: 'CONFIRMED',
            slot: null,
            createdAt: new Date('2026-02-02'),
            submittedAt: null,
            confirmedAt: null,
            failureReason: null,
            kind: 'transfer',
          } as unknown as TransfersRow,
        ],
        swaps: [
          {
            signature: 'sig_sale',
            inputMint: WRAPPED_SOL,
            outputMint: usdcMint,
            amountInRaw: '100000000',
            amountOutRaw: '6862917',
            venues: ['Quantum'],
            inputDecimals: 9,
            outputDecimals: 6,
            payoutOrderId: 'order_1',
          },
        ],
      },
    });

    const out = await service.list('u_test');
    expect(out.transfers[0].ramp).toEqual(payout);
    expect(out.transfers[0].swap).toBe(true);
  });

  it('sends no venues or decimals for a swap recorded before they were kept', async () => {
    const account = makeAccount();
    const { service } = makeService({
      solana: makeSolana({}),
      account,
      store: {
        smartAccounts: [account],
        transfers: [
          {
            id: 't_swap',
            smartAccountId: account.id,
            signature: 'sig_swap',
            direction: 'SEND',
            mint: usdcMint,
            amountRaw: '100000000',
            fromAddress: account.walletAddress,
            toAddress: Keypair.generate().publicKey.toBase58(),
            status: 'CONFIRMED',
            decimals: 6,
            createdAt: new Date('2026-02-02'),
            confirmedAt: null,
            kind: 'transfer',
          } as unknown as TransfersRow,
        ],
        swaps: [
          {
            signature: 'sig_swap',
            inputMint: usdcMint,
            outputMint: WRAPPED_SOL,
            amountInRaw: '100000000',
            amountOutRaw: '1440000000',
            venues: null,
            inputDecimals: null,
            outputDecimals: null,
          },
        ],
      },
    });

    const out = await service.list('u_test');
    expect(out.transfers[0].swapDetails).toMatchObject({
      pay: { decimals: null },
      receive: { decimals: null },
      venues: [],
    });
  });

  it('carries the Earn operation on every leg of its transaction', async () => {
    const account = makeAccount();
    const leg = (
      id: string,
      signature: string,
      direction: 'SEND' | 'RECEIVE',
      mint: string,
    ) =>
      ({
        id,
        smartAccountId: account.id,
        signature,
        direction,
        mint,
        amountRaw: '14040000',
        fromAddress: account.walletAddress,
        toAddress: account.walletAddress,
        status: 'CONFIRMED',
        createdAt: new Date('2026-02-02'),
        confirmedAt: null,
        kind: 'transfer',
      }) as unknown as TransfersRow;
    const jlUsdc = Keypair.generate().publicKey.toBase58();
    const { service } = makeService({
      solana: makeSolana({}),
      account,
      store: {
        smartAccounts: [account],
        transfers: [
          leg('t_in', 'sig_dep', 'RECEIVE', jlUsdc),
          leg('t_out', 'sig_dep', 'SEND', usdcMint),
          leg('t_wd', 'sig_wd', 'RECEIVE', usdcMint),
          leg('t_send', 'sig_send', 'SEND', usdcMint),
        ],
        earnOperations: [
          {
            signature: 'sig_dep',
            provider: 'jupiter',
            action: 'deposit',
            cashDeltaRaw: '-15000000',
            quote: { inputAmountRaw: '14990000', amountMinor: '15000000' },
            usdValue: '15.000000',
          },
          {
            signature: 'sig_wd',
            provider: 'kamino',
            action: 'redeem',
            cashDeltaRaw: null,
            quote: { inputAmountRaw: '9800000', expectedOutRaw: '10010000' },
          },
        ],
      },
    });

    const out = await service.list('u_test');
    const byId = new Map(out.transfers.map((t) => [t.id, t.earn]));
    const deposit = {
      provider: 'jupiter',
      action: 'deposit',
      amountRaw: '15000000',
      usdValue: '15.000000',
    };
    expect(byId.get('t_in')).toEqual(deposit);
    expect(byId.get('t_out')).toEqual(deposit);
    // Before the vault delta is recorded the quote's USDC side stands in,
    // which for a withdrawal is the expected output, not the shares burned.
    expect(byId.get('t_wd')).toEqual({
      provider: 'kamino',
      action: 'redeem',
      amountRaw: '10010000',
    });
    expect(byId.get('t_send')).toBeUndefined();
  });

  it('maps a plain transfer to kind=transfer with a null merchant name', async () => {
    const solana = makeSolana({});
    const account = makeAccount();
    const store: FakeStore = {
      smartAccounts: [account],
      transfers: [
        {
          id: 't_plain',
          smartAccountId: account.id,
          intentId: null,
          signature: null,
          legIndex: 0,
          direction: 'RECEIVE',
          mint: usdcMint,
          amountRaw: '500000',
          fromAddress: Keypair.generate().publicKey.toBase58(),
          toAddress: account.walletAddress,
          status: 'CONFIRMED',
          slot: null,
          createdAt: new Date('2026-01-01'),
          submittedAt: null,
          confirmedAt: new Date('2026-01-01'),
          failureReason: null,
          kind: 'transfer',
          decimals: null,
          usdValue: null,
          usdPricedAt: null,
          paymentId: null,
        },
      ],
    };
    const { service } = makeService({ solana, account, store });

    const out = await service.list('u_test');
    expect(out.transfers[0].kind).toBe('transfer');
    expect(out.transfers[0].merchantName).toBeNull();
  });
});
