import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import { retryBackoff } from '../../common/retry-backoff';
import { BankingRegistry } from './banking.registry';
import { BitnobError, type BitnobAdapter } from './bitnob.adapter';
import type { BitnobNotification } from './bitnob-webhook.controller';
import {
  NairaLedgerService,
  type NairaLedgerEntry,
} from './naira-ledger.service';

type Claim = {
  id: string;
  query_claim: string;
  query_attempts: number;
  notification: BitnobNotification;
};
export interface NairaLedgerView {
  provider: 'bitnob';
  environment: 'sandbox';
  currency: 'NGN';
  /** False when Bitnob is not the provider holding Consumers' naira here. */
  available: boolean;
  /** Null when the Consumer has no active account. */
  balanceMinor: string | null;
  entries: NairaLedgerEntry[];
}
type Verdict =
  | { status: 'reconciled'; result: unknown }
  | { status: 'needs_attention'; error: string; result?: unknown }
  | { status: 'retry'; error: string };

const MAX_ATTEMPTS = 6;
const CATCH_UP_EVERY_MS = 15_000;
const CATCH_UP_WAIT_MS = 3_000;
const REARM_CAP_MS = 10 * 60_000;

/**
 * Turns Bitnob deposits into naira on the right Consumer's ledger.
 *
 * Nothing here runs on a timer of its own. A delivery starts the work, a
 * failed attempt arms one retry, and a Consumer opening their balance catches
 * up on anything a delivery missed, so an idle app asks the database nothing.
 */
@Injectable()
export class BitnobDepositsService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(BitnobDepositsService.name);
  private readonly caughtUp = new Map<string, number>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly banking: BankingRegistry,
    private readonly ledger: NairaLedgerService,
  ) {}

  /** Deliveries a restart left unprocessed are picked up once, here. */
  onApplicationBootstrap() {
    void this.drain();
  }

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
  }

  /** Works through every deposit delivery that is due. Safe to call at any time. */
  drain(): Promise<void> {
    if (this.running) {
      // A delivery filed while a pass is finishing would otherwise wait for
      // the retry timer.
      this.again = true;
      return this.running;
    }
    this.running = this.pass().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        void this.drain();
      }
    });
    return this.running;
  }

  /**
   * Reads the Consumer's account at Bitnob and credits any settled deposit
   * the ledger does not have yet. Waits briefly, then lets the read carry on
   * behind the answer.
   */
  async catchUp(ownerId: string): Promise<void> {
    const bitnob = this.bitnob();
    if (!bitnob) return;
    const last = this.caughtUp.get(ownerId) ?? 0;
    if (Date.now() - last < CATCH_UP_EVERY_MS) return;
    if (this.caughtUp.size > 10_000) this.caughtUp.clear();
    this.caughtUp.set(ownerId, Date.now());
    const work = this.readAccount(ownerId, bitnob.adapter).catch(() => {
      this.caughtUp.delete(ownerId);
      this.logger.warn('bitnob.deposits.catch_up_failed');
    });
    let wait: NodeJS.Timeout | undefined;
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        wait = setTimeout(resolve, CATCH_UP_WAIT_MS);
      }),
    ]);
    clearTimeout(wait);
  }

  /** The Consumer's naira and what made it up, after catching up on deposits. */
  async nairaStatement(ownerId: string): Promise<NairaLedgerView> {
    const view: NairaLedgerView = {
      provider: 'bitnob',
      environment: 'sandbox',
      currency: 'NGN',
      available: false,
      balanceMinor: null,
      entries: [],
    };
    if (
      !this.bitnob() ||
      this.config.get<string>('FIAT_NGN_ACCOUNT_PROVIDER') !== 'bitnob'
    )
      return view;
    await this.catchUp(ownerId);
    const statement = await this.ledger.statement(ownerId, 'bitnob', 'sandbox');
    return {
      ...view,
      available: true,
      balanceMinor: statement?.balanceMinor ?? null,
      entries: statement?.entries ?? [],
    };
  }

  private bitnob(): { adapter: BitnobAdapter; clientId: string } | null {
    if (this.config.get<string>('NODE_ENV') === 'production') return null;
    const adapter = this.banking.bitnob();
    const clientId = this.config.get<string>('BITNOB_SANDBOX_CLIENT_ID');
    return adapter && clientId ? { adapter, clientId } : null;
  }

  private async readAccount(ownerId: string, adapter: BitnobAdapter) {
    const found = await this.db.client.execute(sql`
      SELECT account->>'providerAccountId' AS provider_account_id
      FROM fiat_bank_accounts
      WHERE owner_id = ${ownerId} AND provider = 'bitnob'
        AND environment = 'sandbox' AND status = 'active'
    `);
    const providerAccountId = (
      found.rows[0] as { provider_account_id: string | null } | undefined
    )?.provider_account_id;
    if (!providerAccountId) return;
    for (const deposit of await adapter.recentDeposits(providerAccountId)) {
      if (deposit.status !== 'succeeded') continue;
      await this.ledger.creditDeposit({
        provider: 'bitnob',
        environment: 'sandbox',
        providerAccountId,
        transactionId: deposit.transactionId,
        amountMinor: deposit.amountMinor,
        reference: deposit.reference,
        occurredAt: deposit.createdAt,
      });
    }
  }

  private async pass(): Promise<void> {
    const bitnob = this.bitnob();
    if (!bitnob) return;
    try {
      while (await this.next(bitnob.adapter, bitnob.clientId)) {
        // Each call settles one delivery.
      }
      await this.arm(bitnob.clientId);
    } catch {
      this.logger.warn('bitnob.deposits.drain_failed');
    }
  }

  private async next(
    adapter: BitnobAdapter,
    clientId: string,
  ): Promise<boolean> {
    // Claimed across processes, with the lock released before any HTTP call.
    // A lease that outlives a crash is reclaimed once it lapses.
    const claimId = randomUUID();
    const claimed = await this.db.client.execute(sql`
      UPDATE fiat_bank_notifications SET query_claim = ${claimId},
        query_attempts = query_attempts + 1,
        next_query_at = now() + interval '2 minutes'
      WHERE id = (
        SELECT id FROM fiat_bank_notifications
        WHERE provider = 'bitnob' AND environment = 'sandbox'
          AND merchant_id = ${clientId} AND status = 'received'
          AND notification->>'eventType' = 'deposit'
          AND next_query_at <= now()
        ORDER BY next_query_at, received_at
        FOR UPDATE SKIP LOCKED LIMIT 1
      ) RETURNING id, query_claim, query_attempts, notification
    `);
    const claim = claimed.rows[0] as Claim | undefined;
    if (!claim) return false;
    let verdict = await this.settle(adapter, claim.notification);
    if (verdict.status === 'retry' && claim.query_attempts >= MAX_ATTEMPTS)
      verdict = { status: 'needs_attention', error: verdict.error };
    const delay =
      verdict.status === 'retry'
        ? retryBackoff(claim.query_attempts, 5, 300)
        : 0;
    await this.db.client.execute(sql`
      UPDATE fiat_bank_notifications SET query_claim = NULL, queried_at = now(),
        status = ${verdict.status === 'retry' ? 'received' : verdict.status},
        query_error = ${verdict.status === 'reconciled' ? null : verdict.error},
        query_result = ${
          'result' in verdict && verdict.result !== undefined
            ? JSON.stringify(verdict.result)
            : null
        }::jsonb,
        next_query_at = now() + ${delay} * interval '1 second'
      WHERE id = ${claim.id} AND query_claim = ${claim.query_claim}
        AND status = 'received'
    `);
    return true;
  }

  /**
   * The delivery only says where to look. The amount credited is always the
   * one Bitnob reports for that transaction on that account; a delivery that
   * claimed a different amount is flagged once the real one is credited.
   */
  private async settle(
    adapter: BitnobAdapter,
    notification: BitnobNotification,
  ): Promise<Verdict> {
    const { virtualAccountId, amountMinor, transactionId } = notification;
    if (!virtualAccountId || !amountMinor)
      return { status: 'needs_attention', error: 'DELIVERY_INCOMPLETE' };
    try {
      const deposit = await adapter.findDeposit(
        virtualAccountId,
        transactionId,
      );
      if (!deposit) return { status: 'retry', error: 'DEPOSIT_NOT_VISIBLE' };
      if (deposit.status === 'pending')
        return { status: 'retry', error: 'DEPOSIT_PENDING' };
      if (deposit.status !== 'succeeded')
        return {
          status: 'needs_attention',
          error: 'DEPOSIT_NOT_SETTLED',
          result: deposit,
        };
      const credit = await this.ledger.creditDeposit({
        provider: 'bitnob',
        environment: 'sandbox',
        providerAccountId: virtualAccountId,
        transactionId: deposit.transactionId,
        amountMinor: deposit.amountMinor,
        reference: deposit.reference,
        occurredAt: deposit.createdAt,
      });
      // The account can be a moment behind its first deposit while it is
      // still being opened, so this is worth another look.
      if (credit.outcome === 'account_unknown')
        return { status: 'retry', error: 'ACCOUNT_UNKNOWN' };
      return deposit.amountMinor === amountMinor
        ? { status: 'reconciled', result: deposit }
        : {
            status: 'needs_attention',
            error: 'DELIVERY_AMOUNT_DIFFERS',
            result: deposit,
          };
    } catch (error) {
      return {
        status: 'retry',
        error:
          error instanceof BitnobError ? error.code : 'RECONCILIATION_FAILED',
      };
    }
  }

  private async arm(clientId: string): Promise<void> {
    const due = await this.db.client.execute(sql`
      SELECT EXTRACT(EPOCH FROM (MIN(next_query_at) - now())) AS seconds
      FROM fiat_bank_notifications
      WHERE provider = 'bitnob' AND environment = 'sandbox'
        AND merchant_id = ${clientId} AND status = 'received'
        AND notification->>'eventType' = 'deposit'
    `);
    const seconds = (due.rows[0] as { seconds: string | null } | undefined)
      ?.seconds;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (seconds === null || seconds === undefined) return;
    this.timer = setTimeout(
      () => void this.drain(),
      Math.min(Math.max(Number(seconds) * 1000, 1_000), REARM_CAP_MS),
    );
    this.timer.unref();
  }
}
