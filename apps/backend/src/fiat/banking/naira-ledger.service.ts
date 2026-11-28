import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service';

export interface NairaLedgerEntry {
  id: string;
  kind: 'deposit';
  amountMinor: string;
  reference: string | null;
  occurredAt: string;
}
export interface NairaStatement {
  balanceMinor: string;
  entries: NairaLedgerEntry[];
}
export type DepositCredit =
  | { outcome: 'credited' | 'already_credited'; ownerId: string }
  | { outcome: 'account_unknown' };

type Environment = 'sandbox' | 'production';
const ENTRY_LIMIT = 50;

/**
 * The record of naira a Consumer keeps with a provider that pools deposits.
 * It holds no money itself: the provider's company balance does, and this is
 * what says whose it is. Every caller must have read the amount back from
 * the provider first; nothing here checks a claim.
 */
@Injectable()
export class NairaLedgerService {
  constructor(private readonly db: DbService) {}

  /**
   * Adds a deposit to the Consumer whose account it was paid into. The same
   * provider transaction can be credited once, so a webhook, its redelivery
   * and a later catch-up read can all report it safely.
   */
  async creditDeposit(input: {
    provider: string;
    environment: Environment;
    providerAccountId: string;
    transactionId: string;
    amountMinor: string;
    reference: string;
    occurredAt: string;
  }): Promise<DepositCredit> {
    if (!/^[1-9]\d{0,17}$/.test(input.amountMinor))
      throw new Error('NAIRA_LEDGER_INVALID_AMOUNT');
    const occurredAt = new Date(input.occurredAt);
    if (Number.isNaN(occurredAt.getTime()))
      throw new Error('NAIRA_LEDGER_INVALID_TIME');
    return this.db.client.transaction(async (tx) => {
      // Everything that changes one account's balance queues on its row.
      const found = await tx.execute(sql`
        SELECT id, owner_id FROM fiat_bank_accounts
        WHERE provider = ${input.provider} AND environment = ${input.environment}
          AND status = 'active'
          AND account->>'providerAccountId' = ${input.providerAccountId}
        FOR UPDATE
      `);
      const account = found.rows[0] as
        | { id: string; owner_id: string }
        | undefined;
      if (!account) return { outcome: 'account_unknown' as const };
      const added = await tx.execute(sql`
        INSERT INTO fiat_naira_ledger
          (id, account_id, owner_id, provider, environment, kind, amount_minor,
           evidence_reference, provider_reference, occurred_at)
        VALUES (${randomUUID()}, ${account.id}, ${account.owner_id},
          ${input.provider}, ${input.environment}, 'deposit',
          ${input.amountMinor}::bigint, ${input.transactionId},
          ${input.reference}, ${occurredAt.toISOString()}::timestamptz)
        ON CONFLICT (provider, environment, kind, evidence_reference) DO NOTHING
        RETURNING id
      `);
      return {
        outcome: added.rows.length
          ? ('credited' as const)
          : ('already_credited' as const),
        ownerId: account.owner_id,
      };
    });
  }

  /** Null when the Consumer has no active account with that provider. */
  async statement(
    ownerId: string,
    provider: string,
    environment: Environment,
  ): Promise<NairaStatement | null> {
    const balance = await this.db.client.execute(sql`
      SELECT a.id, COALESCE(SUM(l.amount_minor), 0)::text AS balance_minor
      FROM fiat_bank_accounts a
      LEFT JOIN fiat_naira_ledger l ON l.account_id = a.id
      WHERE a.owner_id = ${ownerId} AND a.provider = ${provider}
        AND a.environment = ${environment} AND a.status = 'active'
      GROUP BY a.id
    `);
    const account = balance.rows[0] as
      | { id: string; balance_minor: string }
      | undefined;
    if (!account) return null;
    const entries = await this.db.client.execute(sql`
      SELECT id, kind, amount_minor::text AS amount_minor, provider_reference,
        occurred_at
      FROM fiat_naira_ledger WHERE account_id = ${account.id}
      ORDER BY occurred_at DESC, created_at DESC LIMIT ${ENTRY_LIMIT}
    `);
    return {
      balanceMinor: account.balance_minor,
      entries: (
        entries.rows as {
          id: string;
          kind: 'deposit';
          amount_minor: string;
          provider_reference: string | null;
          occurred_at: Date;
        }[]
      ).map((row) => ({
        id: row.id,
        kind: row.kind,
        amountMinor: row.amount_minor,
        reference: row.provider_reference,
        occurredAt: new Date(row.occurred_at).toISOString(),
      })),
    };
  }
}
