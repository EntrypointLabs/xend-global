import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import { FiatError } from '../fiat.errors';
import {
  BankAccountRefused,
  type BankAccountRefusalReason,
} from './account-refusal';
import { BankingRegistry } from './banking.registry';
import type { BankAccount } from './banking-provider.interface';
import { CreateNairaAccountBody } from './accounts.types';
import type {
  CreateNairaAccountInput,
  NairaAccountRecord,
} from './accounts.types';

type AccountRow = {
  id: string;
  provider: string;
  account_reference: string;
  environment: 'sandbox';
  status: NairaAccountRecord['status'];
  account: BankAccount | null;
  created_at: Date;
  updated_at: Date;
};
const view = (row: AccountRow): NairaAccountRecord => ({
  id: row.id,
  provider: row.provider,
  environment: row.environment,
  currency: 'NGN',
  status: row.status,
  account: row.account && {
    provider: row.account.provider,
    reference: row.account.reference,
    accountNumber: row.account.accountNumber,
    accountName: row.account.accountName,
    bankName: row.account.bankName,
    currency: row.account.currency,
    custody: row.account.custody,
  },
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});
const REFUSALS: Record<
  BankAccountRefusalReason,
  [code: string, message: string, status: number]
> = {
  identity_incomplete: [
    'ACCOUNT_IDENTITY_REQUIRED',
    'Add your BVN, date of birth and phone number to open your account.',
    422,
  ],
  identity_mismatch: [
    'ACCOUNT_IDENTITY_MISMATCH',
    "Those details don't match your BVN record. Check your name and date of birth.",
    422,
  ],
  details_in_use: [
    'ACCOUNT_DETAILS_IN_USE',
    'These details are already linked to another account.',
    409,
  ],
  verification_unavailable: [
    'VERIFICATION_UNAVAILABLE',
    "We couldn't check your BVN right now. Try again in a few minutes.",
    503,
  ],
  unavailable: [
    'ACCOUNT_UNAVAILABLE',
    "Naira accounts aren't available right now.",
    503,
  ],
  provider_refused: [
    'ACCOUNT_REFUSED',
    "We couldn't open your account. Try again later.",
    422,
  ],
};

/** Actual sandbox account provisioning. Never credits money or treats an account as KYC approval. */
@Injectable()
export class NairaAccountsService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly registry: BankingRegistry,
  ) {}

  private provider() {
    const selected = this.config.get<string>('FIAT_NGN_ACCOUNT_PROVIDER');
    return selected === 'nomba' || selected === 'paga' || selected === 'bitnob'
      ? selected
      : null;
  }

  private available(provider: string | null) {
    return (
      this.config.get<string>('NODE_ENV') !== 'production' &&
      provider !== null &&
      this.registry.accountProvisioningReady(provider)
    );
  }

  @Interval(60_000)
  async scheduledSweepStale() {
    // Sandbox rows only exist where the sandbox runs; elsewhere this would be
    // a query every minute that keeps an idle database awake.
    if (!this.available(this.provider())) return;
    await this.sweepStale();
  }

  async sweepStale(ownerId?: string) {
    await this.db.client.execute(sql`
      UPDATE fiat_bank_accounts SET status = 'needs_attention', updated_at = now()
      WHERE ${ownerId ? sql`owner_id = ${ownerId} AND` : sql``} environment = 'sandbox' AND status = 'creating'
        AND created_at < now() - interval '2 minutes'
    `);
  }

  async list(ownerId: string) {
    const result = await this.db.client.execute(sql`
      SELECT * FROM fiat_bank_accounts WHERE owner_id = ${ownerId}
        AND environment = 'sandbox' ORDER BY created_at ASC
    `);
    const provider = this.provider();
    const available = this.available(provider);
    return {
      provider,
      environment: 'sandbox' as const,
      available,
      reconciliationAvailable:
        available && !!this.registry.accountReader(provider!),
      // An unconfirmed account can be asked for again with the same details.
      resubmissionAvailable:
        available &&
        this.registry.accountProvider(provider!).idempotentCreate === true,
      accounts: (result.rows as AccountRow[]).map(view),
    };
  }

  /** Requery the retained claim only. A failed creation is never resubmitted here. */
  async reconcile(ownerId: string, accountId: string) {
    await this.sweepStale(ownerId);
    const result = await this.db.client.execute(sql`
      SELECT * FROM fiat_bank_accounts WHERE id = ${accountId} AND owner_id = ${ownerId}
        AND environment = 'sandbox'
    `);
    const row = result.rows[0] as AccountRow | undefined;
    if (!row) throw new NotFoundException('Account not found.');
    const reader = this.registry.accountReader(row.provider);
    if (
      row.provider !== this.provider() ||
      !this.available(row.provider) ||
      !reader
    )
      throw new ServiceUnavailableException(
        'Sandbox account reconciliation is unavailable.',
      );
    // In-flight creation must finish or age out before a reconciliation can run.
    if (row.status !== 'needs_attention') return view(row);
    try {
      const account = await reader.retrieveAccount(
        row.account_reference,
        randomUUID(),
      );
      if (
        account.provider !== row.provider ||
        account.reference !== row.account_reference ||
        account.currency !== 'NGN' ||
        !/^\d{10}$/.test(account.accountNumber) ||
        !account.accountName ||
        !account.bankName ||
        (account.custody !== 'pooled' && account.custody !== 'individual') ||
        (row.account &&
          (account.accountNumber !== row.account.accountNumber ||
            account.accountName !== row.account.accountName))
      )
        throw new Error('BANK_ACCOUNT_RESPONSE_MISMATCH');
      await this.db.client.execute(sql`
        UPDATE fiat_bank_accounts SET status = 'active', account = ${JSON.stringify(account)}::jsonb,
          updated_at = now()
        WHERE id = ${accountId} AND owner_id = ${ownerId} AND status = 'needs_attention'
      `);
    } catch {
      // Keep the uncertain claim, including after uniqueness conflicts. Never
      // downgrade an account that a concurrent matched requery already activated.
    }
    const current = await this.db.client.execute(sql`
      SELECT * FROM fiat_bank_accounts WHERE id = ${accountId} AND owner_id = ${ownerId}
        AND environment = 'sandbox'
    `);
    return view(current.rows[0] as AccountRow);
  }

  async create(ownerId: string, raw: CreateNairaAccountInput) {
    const input = CreateNairaAccountBody.parse(raw);
    const provider = this.provider();
    if (!provider || !this.available(provider))
      throw new ServiceUnavailableException(
        'Credentialed sandbox banking provider is not configured.',
      );
    const adapter = this.registry.accountProvider(provider);
    let id: string = randomUUID();
    // Paga requires 12–30 characters. Stable values are retained for operator requery.
    let accountReference = `xna${randomBytes(10).toString('hex')}`;
    let firstAttempt = true;
    const claim = await this.db.client.execute(sql`
      INSERT INTO fiat_bank_accounts
        (id, owner_id, provider, environment, status, account_reference)
      VALUES (${id}, ${ownerId}, ${provider}, 'sandbox', 'creating', ${accountReference})
      ON CONFLICT (owner_id, provider, environment) DO NOTHING RETURNING *
    `);
    if (!claim.rows.length) {
      // Only a provider that recognises its own reference may be asked again,
      // and only under the reference the unconfirmed attempt used.
      const repeat = adapter.idempotentCreate
        ? await this.db.client.execute(sql`
            UPDATE fiat_bank_accounts SET status = 'creating', updated_at = now()
            WHERE owner_id = ${ownerId} AND provider = ${provider}
              AND environment = 'sandbox' AND status = 'needs_attention'
            RETURNING *
          `)
        : null;
      const unconfirmed = repeat?.rows[0] as AccountRow | undefined;
      if (!unconfirmed) {
        const existing = await this.list(ownerId);
        return existing.accounts.find(
          (account) => account.provider === provider,
        )!;
      }
      id = unconfirmed.id;
      accountReference = unconfirmed.account_reference;
      firstAttempt = false;
    }

    try {
      const account = await adapter.createAccount({
        ...input,
        reference: id,
        accountReference,
      });
      if (
        account.provider !== provider ||
        account.reference !== accountReference ||
        account.currency !== 'NGN' ||
        !/^\d{10}$/.test(account.accountNumber) ||
        !account.accountName ||
        !account.bankName
      )
        throw new Error('BANK_ACCOUNT_RESPONSE_MISMATCH');
      const saved = await this.db.client.execute(sql`
        UPDATE fiat_bank_accounts SET status = 'active',
          account = ${JSON.stringify(account)}::jsonb, updated_at = now()
        WHERE id = ${id} AND owner_id = ${ownerId} RETURNING *
      `);
      return view(saved.rows[0] as AccountRow);
    } catch (error) {
      if (error instanceof BankAccountRefused) {
        // A refusal proves nothing was opened by this attempt. An earlier
        // unconfirmed one may still have been, so its reference is kept.
        await this.db.client.execute(
          firstAttempt
            ? sql`DELETE FROM fiat_bank_accounts
                WHERE id = ${id} AND owner_id = ${ownerId} AND account IS NULL`
            : sql`UPDATE fiat_bank_accounts SET status = 'needs_attention', updated_at = now()
                WHERE id = ${id} AND owner_id = ${ownerId} AND status = 'creating'`,
        );
        throw new FiatError(...REFUSALS[error.reason]);
      }
      // Do not store provider error payloads: they can contain identity data.
      // An unconfirmed submission needs deliberate reconciliation before retry.
      const failed = await this.db.client.execute(sql`
        UPDATE fiat_bank_accounts SET status = 'needs_attention', updated_at = now()
        WHERE id = ${id} AND owner_id = ${ownerId} RETURNING *
      `);
      return view(failed.rows[0] as AccountRow);
    }
  }
}
