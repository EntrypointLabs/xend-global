import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  bigint,
  integer,
  boolean,
  numeric,
  jsonb,
  index,
  uniqueIndex,
  uuid,
  check,
  customType,
  date,
  primaryKey,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { createId } from '@paralleldrive/cuid2';
import type { FiatQuote, FiatOrder } from '../fiat/fiat.types';

// A provider notification is a request to reconcile, never a money balance.
export const fiatBankNotifications = pgTable(
  'fiat_bank_notifications',
  {
    id: uuid('id').primaryKey(),
    provider: text('provider').notNull(),
    environment: text('environment').notNull(),
    merchantId: text('merchant_id').notNull(),
    eventId: text('event_id').notNull(),
    transactionId: text('transaction_id').notNull(),
    signedHash: text('signed_hash').notNull(),
    notification: jsonb('notification').notNull(),
    status: text('status').notNull().default('received'),
    queryAttempts: integer('query_attempts').notNull().default(0),
    queryClaim: uuid('query_claim'),
    nextQueryAt: timestamp('next_query_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    queriedAt: timestamp('queried_at', { withTimezone: true }),
    queryResult: jsonb('query_result'),
    queryError: text('query_error'),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('fiat_bank_notifications_identity_key').on(
      table.provider,
      table.environment,
      table.merchantId,
      table.eventId,
    ),
    index('fiat_bank_notifications_due')
      .on(
        table.provider,
        table.environment,
        table.merchantId,
        table.nextQueryAt,
      )
      .where(sql`${table.status} = 'received'`),
    check(
      'fiat_bank_notifications_query_attempts_check',
      sql`${table.queryAttempts} >= 0`,
    ),
    check(
      'fiat_bank_notifications_environment_check',
      sql`${table.environment} IN ('sandbox', 'production')`,
    ),
    check(
      'fiat_bank_notifications_status_check',
      sql`${table.status} IN ('received', 'needs_attention', 'reconciled')`,
    ),
  ],
);

// Provider references stay opaque; changing an adapter never changes the schema.
export const fiatQuotes = pgTable('fiat_quotes', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  payload: jsonb('payload').$type<FiatQuote>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});
export const fiatOrders = pgTable(
  'fiat_orders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    quoteId: text('quote_id')
      .notNull()
      .references(() => fiatQuotes.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    providerReference: text('provider_reference'),
    payload: jsonb('payload').$type<FiatOrder>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex('fiat_order_request_unique').on(t.userId, t.idempotencyKey),
    uniqueIndex('fiat_order_quote_unique').on(t.quoteId),
    index('fiat_order_owner_idx').on(t.userId, t.createdAt),
    index('fiat_order_provider_ref_idx').on(t.providerReference),
  ],
);
export const fiatOrderEvents = pgTable(
  'fiat_order_events',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => fiatOrders.id),
    eventKey: text('event_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [uniqueIndex('fiat_order_event_unique').on(t.orderId, t.eventKey)],
);

/**
 * A Consumer's identity check with a ramp partner. The BVN itself is never
 * stored: only the partner's customer id and the outcome.
 */
export const fiatVerifications = pgTable(
  'fiat_verifications',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id),
    provider: text('provider').notNull(),
    /** Pseudonym sent to the partner in place of the Prydd user id. */
    externalUserId: text('external_user_id').notNull(),
    customerId: text('customer_id'),
    sessionId: text('session_id'),
    status: text('status').notNull(),
    tier: integer('tier'),
    declineCode: text('decline_code'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex('fiat_verification_external_unique').on(
      t.provider,
      t.externalUserId,
    ),
    uniqueIndex('fiat_verification_customer_unique').on(
      t.provider,
      t.customerId,
    ),
  ],
);

// ---------- Enums ----------
//
// wallet_provider currently only allows 'privy'. Adding 'turnkey' /
// 'crossmint' later is a single ALTER TYPE ... ADD VALUE.

export const walletProviderEnum = pgEnum('wallet_provider', ['privy']);

export const recoveryChannelEnum = pgEnum('recovery_channel', [
  'email',
  'external_wallet',
]);

/**
 * Where a recovery signer sits relative to the on-chain signer set.
 *
 * A signer is only real once the Settings change carrying it has executed, and
 * that waits out the time lock. Both edges therefore have a pending state: the
 * row exists while the chain does not yet agree, and the two are reconciled
 * when the change executes or is rejected.
 */
export const recoverySignerStatusEnum = pgEnum('recovery_signer_status', [
  'pending_add',
  'active',
  'pending_remove',
]);

/**
 * What a proved inbox is being asked to authorise.
 *
 * An enum rather than a boolean so that every use of a proved inbox has to
 * name itself here, and a code issued for one purpose can never be spent on
 * another. Proving the address at sign-up, releasing S3 to a new phone,
 * proving an extra recovery address, proving the address that replaces the
 * one on file, and opening a limited session on an address that already has
 * an Account are the ones that exist.
 */
export const recoveryChallengePurposeEnum = pgEnum(
  'recovery_challenge_purpose',
  [
    'device_rotation',
    'contact_verification',
    'recovery_key_email',
    'contact_rotation',
    'entry_session',
    'primary_rotation',
  ],
);

/**
 * The kinds of thing that show up in Activity without being a payment.
 *
 * Activity is the Consumer's record of what happened to their account, and
 * money is only part of that. Losing a recovery key matters more than most
 * transfers do, so it belongs in the same list rather than buried in settings.
 */
export const accountEventKindEnum = pgEnum('account_event_kind', [
  'recovery_key_added',
  'recovery_key_removed',
  'recovery_key_rotated',
  'wallet_renamed',
  'device_rotated',
  'contact_email_changed',
  'settings_change_staged',
  'settings_change_executed',
  'settings_change_rejected',
  'passkey_enrolled',
  'spending_limit_changed',
]);

export type AccountEventKind = (typeof accountEventKindEnum.enumValues)[number];

export const transferDirectionEnum = pgEnum('transfer_direction', [
  'SEND',
  'RECEIVE',
]);

export const transferStatusEnum = pgEnum('transfer_status', [
  'PENDING',
  'CONFIRMED',
  'FAILED',
]);

// Discriminates a Consumer's Activity row: a plain send/receive vs a
// Payment settlement (correlated to a payments row by settlement signature).
export const transferKindEnum = pgEnum('transfer_kind', [
  'transfer',
  'payment',
]);

export const merchantStatusEnum = pgEnum('merchant_status', [
  'active',
  'suspended',
]);

/** What a Merchant sells, so the app can show a category icon when it has no logo. */
export const MERCHANT_CATEGORIES = [
  'shopping',
  'food_drink',
  'groceries',
  'transport',
  'travel',
  'entertainment',
  'health',
  'services',
  'bills',
  'other',
] as const;
export type MerchantCategory = (typeof MERCHANT_CATEGORIES)[number];
export const merchantCategoryEnum = pgEnum(
  'merchant_category',
  MERCHANT_CATEGORIES,
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const apiKeyModeEnum = pgEnum('api_key_mode', ['test', 'live']);

// Stripe-shaped intent lifecycle. 'created' -> 'authorized' ->
// 'settling' -> 'succeeded' | 'failed'; 'expired' covers TTL before
// authorization or before an authorized Spend is broadcast, and 'canceled'
// covers merchant cancellation before authorization.
export const paymentIntentStatusEnum = pgEnum('payment_intent_status', [
  'created',
  'authorized',
  'settling',
  'succeeded',
  'failed',
  'expired',
  'canceled',
]);

export const paymentAttemptStatusEnum = pgEnum('payment_attempt_status', [
  'authorized',
  'settling',
  'succeeded',
  'failed',
]);

export const webhookDeliveryStatusEnum = pgEnum('webhook_delivery_status', [
  'pending',
  'succeeded',
  'failed',
  'exhausted',
]);

// Settlement provider names (ADR 0015). 'blockradar' is pre-allocated; the
// Blockradar adapter ships in Phase 8 behind the same seam.
export const settlementProviderEnum = pgEnum('settlement_provider', [
  'direct_usdc',
  'blockradar',
  'paj',
]);

// Discriminates how a webhook delivery was materialized: 'event' rows are
// created automatically from a consumed Kafka lifecycle event (at most one
// per endpoint+event, so at-least-once re-consume is idempotent), 'manual'
// rows are operator redeliveries (unbounded, exempt from the auto index).
export const webhookDeliveryOriginEnum = pgEnum('webhook_delivery_origin', [
  'event',
  'manual',
]);

// Merchant KYB verification state. Gates LIVE-mode key issuance only; test
// keys are never gated (KYB never blocks developer experience, only real
// money). Stamped by the manual ops action after registration, beneficial
// ownership, and sanctions checks are done off-system.
export const kybStatusEnum = pgEnum('kyb_status', [
  'pending',
  'verified',
  'rejected',
]);

export const refundStatusEnum = pgEnum('refund_status', [
  'pending',
  'processing',
  'succeeded',
  'failed',
]);

// Off-ramp settlement lifecycle (Phase 8). A settlement row moves
// pending -> swept -> converting -> paid (fiat landed) | failed; a reverse
// (refund) row moves reversing -> reversed | failed.
export const offrampStatusEnum = pgEnum('offramp_status', [
  'pending',
  'swept',
  'converting',
  'paid',
  'failed',
  'reversing',
  'reversed',
]);

// ---------- Tables ----------

export const users = pgTable('users', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  /**
   * Contact address, not a credential.
   *
   * Nullable because identity is the passkey: a Consumer exists from the
   * moment they create one, and the email is asked for afterwards. Still
   * unique, because it anchors the recovery signer and two Accounts must not
   * claim the same inbox.
   */
  email: text('email').unique(),
  /**
   * Set while support is refusing to release the server-held recovery signer,
   * typically because a compromise report is open.
   *
   * On the person rather than a signer row: every sealed recovery key we hold
   * for them is released against an inbox, and a report that one inbox is
   * compromised is a reason to release none of them. It costs the Consumer
   * nothing, since their passkey plus their phone is threshold without us.
   */
  recoveryReleaseFrozenAt: timestamp('recovery_release_frozen_at'),
  /**
   * Whether they want to be told when money arrives.
   *
   * On the person, not the device: it is one switch in the app, it has to
   * survive having no device registered yet, and a re-registered token must
   * not carry the previous owner's answer to whoever signs in next.
   */
  notificationsEnabled: boolean('notifications_enabled')
    .notNull()
    .default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  // Soft-delete marker for account closure. The row (and its smart_accounts /
  // transfers) stays for the financial-recordkeeping retention the privacy
  // policy commits to; JwtStrategy rejects any token for a user with this set.
  deletedAt: timestamp('deleted_at'),
});

/**
 * smart_accounts — one row per (user, wallet provider). The wallet
 * address is the canonical Solana pubkey handed back to clients;
 * provider + provider_user_id are how we ask the provider (Privy today)
 * about the user later (e.g. fresh email on re-auth).
 */
export const smartAccounts = pgTable('smart_accounts', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id),
  walletAddress: text('wallet_address').notNull().unique(),
  provider: walletProviderEnum('provider').notNull().default('privy'),
  providerUserId: text('provider_user_id').notNull().unique(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * Mirrored WebAuthn credential metadata, captured at enrollment and on
 * login. Vendor hedge: if the wallet vendor is unavailable or swapped,
 * the credential inventory survives. public_key is nullable because the
 * server-side vendor SDK omits it; the client supplies it at enrollment.
 */
/**
 * push_devices — where a Consumer's notifications go, and whether they want
 * them.
 *
 * Keyed by the device token rather than by user: one Consumer can hold several
 * devices. This is only an address list — whether they want notifications at
 * all lives on `users`, because the setting is one switch and has to survive a
 * device being replaced.
 *
 * A token is not a secret in the sense a key is, but it does address someone's
 * device, so it is never returned by any read endpoint.
 */
export const pushDevices = pgTable(
  'push_devices',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    /** The provider's address for this installation. */
    token: text('token').notNull().unique(),
    platform: text('platform').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('push_devices_user_idx').on(table.userId)],
);

export const passkeyCredentials = pgTable(
  'passkey_credentials',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    credentialId: text('credential_id').notNull().unique(),
    publicKey: text('public_key'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    userIdx: index('passkey_credentials_user_idx').on(table.userId),
  }),
);

/**
 * transfers:
 *   - intent_id: idempotency key returned by /transfers/prepare and
 *     replayed by /transfers/submit. UNIQUE but nullable.
 *   - direction: 'SEND' | 'RECEIVE'. Inbound (RECEIVE) rows are written
 *     by the RPC tailer.
 *   - mint + amount_raw. amount_raw is text because Solana amounts are
 *     u64 and numeric is unwieldy on the JS side.
 *   - submitted_at + failure_reason: written by /transfers/submit and
 *     the RPC tailer.
 */
/**
 * recovery_signers — the Account's recovery keys (S3 and any the Consumer adds
 * later). One row per signer.
 *
 * An email signer's secret is generated at signup and held here sealed; using
 * it requires proving control of `channel_value`. An external_wallet signer is
 * the Consumer's own key, so `sealed_key` is null and we store only the pubkey.
 *
 * Invariant, enforced in RecoveryService and NOT at the data layer: an Account
 * always keeps at least one recovery signer. The last one can be rotated but
 * never deleted, because deleting it would leave a lost phone unrecoverable.
 */
export const recoverySigners = pgTable(
  'recovery_signers',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    /** The Squads signer pubkey. What actually sits in the signer set. */
    address: text('address').notNull(),
    channel: recoveryChannelEnum('channel').notNull(),
    /** The email address, or the external wallet's own address. */
    channelValue: text('channel_value').notNull(),
    /** Null for external_wallet: the Consumer holds that key, not us. */
    sealedKey: text('sealed_key'),
    /** Which wrapping key sealed it, so the vault key can be rotated. */
    sealedKeyId: text('sealed_key_id'),
    /** The per-seal data key under KMS envelope custody; null for env keys. */
    wrappedDataKey: text('wrapped_data_key'),
    status: recoverySignerStatusEnum('status').notNull().default('active'),
    /**
     * The `transactionIndex` of the Settings change adding or removing this
     * signer, while one is in flight. Null once the chain and this row agree.
     */
    changeIndex: text('change_index'),
    /**
     * The last transaction submitted for that change.
     *
     * Kept so the Activity entry can name the transaction that landed the key.
     * Overwritten by each step, which leaves the execute signature: the step
     * after which the change is actually on chain.
     */
    changeSignature: text('change_signature'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('recovery_signers_user_channel_idx').on(
      table.userId,
      table.channel,
      table.channelValue,
    ),
    // Per Consumer, not global. The same wallet backing two Consumers is a
    // person who signed up twice, or a household sharing one device, and
    // refusing that protects nobody. What must not happen is the same wallet
    // counting twice toward one Consumer's threshold.
    uniqueIndex('recovery_signers_user_address_idx').on(
      table.userId,
      table.address,
    ),
  ],
);

/**
 * recovery_challenges — proof that somebody holds the Consumer's inbox.
 *
 * The row is the second factor in the only flow that opens S3, so it stores
 * the code the way a password is stored, never the code itself. A six-digit
 * code has almost no entropy, which is what `attempts` and the short
 * expiry are for: the guard is the attempt cap, not the hash.
 */
export const recoveryChallenges = pgTable(
  'recovery_challenges',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    purpose: recoveryChallengePurposeEnum('purpose').notNull(),
    /**
     * The address the code went to.
     *
     * For a rotation that is the address already on the Account. For a contact
     * check it is the one being claimed, which deliberately does not reach the
     * user row until this challenge says it was proved.
     */
    target: text('target'),
    /** scrypt over the code, with `salt`. Never the code. */
    codeHash: text('code_hash').notNull(),
    salt: text('salt').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    /** Set once the right code arrives. Starts the window the grant is usable in. */
    verifiedAt: timestamp('verified_at'),
    /** Set when the signature it authorised reached the chain. */
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('recovery_challenges_user_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * signup_tokens: the single-use proof that carries a Consumer from the code
 * they typed to the passkey they create next.
 *
 * A sign-up is two unauthenticated calls with a passkey ceremony between them,
 * and nothing else ties the second call to the address the first one proved.
 * The token is what does. Only its SHA-256 is stored; the raw value is handed
 * out once and never logged.
 */
export const signupTokens = pgTable(
  'signup_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    /** Set by the exchange that spent it. A spent token never validates again. */
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('signup_tokens_user_idx').on(table.userId)],
);

/**
 * entry_sessions: the limited session an email code opens on an Account that
 * already exists.
 *
 * Its own table rather than a `kind` on signup_tokens, because the two are
 * different credentials with different lifecycles. A sign-up token is spent
 * once, by the exchange, and binds a passkey. An entry session is presented
 * on every request until it expires or is revoked, and binds nothing. Kept
 * apart, a query written for one can never read the other. Hash at rest only.
 */
export const entrySessions = pgTable(
  'entry_sessions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('entry_sessions_user_idx').on(table.userId)],
);

/**
 * account_events — everything in Activity that is not a movement of money.
 *
 * A separate table rather than another `transfers.kind`. A transfer row is
 * shaped around money (direction, mint, amount, addresses, confirmation), and
 * a renamed wallet has none of that; bolting it on would make most of those
 * columns nullable and leave the meaning to a discriminator.
 *
 * `dedupe_key` is what makes recording an event safe from a reconciler. The
 * settle path is deliberately idempotent and runs again on every poll until the
 * chain agrees, so an insert with no guard would write one row per poll.
 */
export const accountEvents = pgTable(
  'account_events',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    kind: accountEventKindEnum('kind').notNull(),
    /**
     * What the event is about, in the Consumer's terms: the email or wallet
     * address of a recovery key, or the name a wallet was given.
     */
    subject: text('subject'),
    /** What it replaced, where the change is from-to rather than a one-off. */
    previousSubject: text('previous_subject'),
    /**
     * Identifies the underlying fact, not this row. Two attempts to record the
     * same thing carry the same key and the second is a no-op.
     */
    dedupeKey: text('dedupe_key').notNull(),
    /**
     * The transaction that landed it, where there was one.
     *
     * Nullable because not every event reaches the chain: renaming a wallet is
     * a local fact, and an older event recorded before the signature was
     * carried has none.
     */
    signature: text('signature'),
    /**
     * When it happened, which is not when it was written. A key added on chain
     * yesterday is recorded the moment the app next opens, and the Consumer
     * should see yesterday.
     */
    occurredAt: timestamp('occurred_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('account_events_dedupe_idx').on(table.dedupeKey),
    index('account_events_user_time_idx').on(table.userId, table.occurredAt),
  ],
);

/**
 * squads_accounts — the Consumer's Squads smart account (ADR 0025).
 *
 * Separate from smart_accounts, which describes the Privy embedded wallet.
 * The two coexist: Privy remains the primary signer, and its wallet is also
 * what the pre-multisig balances sit in until they are swept across.
 */
export const squadsAccounts = pgTable('squads_accounts', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id),
  /**
   * Assigned by the program's global counter at creation, not derived.
   * An Account address cannot be recomputed from its signer set, so losing
   * this column loses the ability to re-derive the addresses below.
   */
  settingsSeed: bigint('settings_seed', { mode: 'bigint' }).notNull(),
  /** Holds the signer set and threshold. Never holds money. */
  settingsAddress: text('settings_address').notNull().unique(),
  /** Where the money lives. This is the Consumer's address everywhere. */
  vaultAddress: text('vault_address').notNull().unique(),
  /** S1, the Privy embedded wallet. Present on every spend. */
  primarySigner: text('primary_signer').notNull(),
  /** S2, the Turnkey sub-organization's Solana address. */
  approvalSigner: text('approval_signer').notNull(),
  approvalSubOrgId: text('approval_sub_org_id').notNull().unique(),
  /**
   * The approval signer a device rotation is moving to, while the settings
   * change carrying it waits out the time lock.
   *
   * Held beside the live one rather than replacing it, because the swap is not
   * real until the chain executes it. Overwriting on stage would leave a
   * Consumer whose change is rejected pointing at a key that was never in the
   * signer set.
   */
  pendingApprovalSigner: text('pending_approval_signer'),
  pendingApprovalSubOrgId: text('pending_approval_sub_org_id'),
  pendingApprovalChangeIndex: text('pending_approval_change_index'),
  /**
   * The primary signer a passkey replacement is moving to, and the Privy user
   * behind it, while the settings change carrying them waits out the lock.
   * The live columns and the smart_accounts binding move only on execution.
   */
  pendingPrimarySigner: text('pending_primary_signer'),
  pendingPrimaryProviderId: text('pending_primary_provider_id'),
  pendingPrimaryChangeIndex: text('pending_primary_change_index'),
  /**
   * The seed of the policy holding this Account's Spending Limit.
   *
   * Null means the seed provisioning wrote, which is every Account created so
   * far. It only differs once a limit has been removed and set again: the
   * program assigns policy seeds in order from a counter on the Settings and
   * never gives one back, so the replacement policy lands past the original
   * seed and nothing could find it without this.
   */
  spendingLimitPolicySeed: bigint('spending_limit_policy_seed', {
    mode: 'bigint',
  }),
  /**
   * The Spending Limit change in flight, held here rather than in a cache
   * because a proposal can sit unproposed or unapproved for as long as the
   * Consumer leaves it, and the terms it installs are the only description of
   * it anything holds. Losing them strands a change the chain can still take.
   *
   * The index is the marker: null means nothing is staged. A staged removal
   * carries an index and no amount.
   */
  pendingSpendingLimitChangeIndex: text('pending_spending_limit_change_index'),
  pendingSpendingLimitAmount: text('pending_spending_limit_amount'),
  pendingSpendingLimitPolicySeed: bigint('pending_spending_limit_policy_seed', {
    mode: 'bigint',
  }),
  /** The change creates the policy rather than rewriting one already there. */
  pendingSpendingLimitCreating: boolean('pending_spending_limit_creating'),
  pendingSpendingLimitPeriod: text('pending_spending_limit_period'),
  /** The terms being replaced, kept because the outcome is recorded against them. */
  pendingSpendingLimitPrevious: text('pending_spending_limit_previous'),
  /**
   * The change in flight that brings the above-limit policy up to the current
   * program allowlist, which is what lets an Account provisioned before Swap
   * use it. Null means nothing is staged.
   */
  pendingSwapAccessChangeIndex: text('pending_swap_access_change_index'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * swaps: the swaps this backend broadcast, by signature.
 *
 * A swap reaches Activity as the movements it caused, which arrive from the
 * chain indexer with no idea why they happened: money left for an address
 * nobody knows and something else arrived. This is what says those rows were
 * the Consumer's own swap. It is a label for rows that exist anyway, never a
 * record of whether the swap settled.
 */
export const swaps = pgTable('swaps', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  signature: text('signature').notNull().unique(),
  inputMint: text('input_mint').notNull(),
  outputMint: text('output_mint').notNull(),
  /** Integer strings at each mint's own decimals. The output is as quoted. */
  amountInRaw: text('amount_in_raw').notNull(),
  amountOutRaw: text('amount_out_raw').notNull(),
  /**
   * The venues the route ran through, in order, as the provider names them.
   * Null on swaps recorded before this was kept.
   */
  venues: text('venues').array(),
  /** Each mint's decimals, so the trade can be shown without looking them up. */
  inputDecimals: integer('input_decimals'),
  outputDecimals: integer('output_decimals'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

/**
 * approval_signers — the Turnkey sub-organization backing S2, recorded the
 * moment it exists rather than when the Account completes.
 *
 * Enrolment creates the sub-organization first and writes squads_accounts
 * last, so anything failing in between (an unfunded payer, a lost seed race)
 * leaves a real sub-organization with no row referencing it. Without this
 * table the retry cannot find it and mints another, stranding the first with
 * the Consumer's hardware key registered on it.
 *
 * Keyed by (user, hardware key) rather than by user alone: the sub-org's
 * authenticator IS that hardware key, so a Consumer enrolling from a new
 * device genuinely needs a new sub-organization, and reusing the old one
 * would hand them an S2 their device cannot sign for.
 */
/**
 * Settings changes a Consumer has already been told about.
 *
 * The watcher runs on a timer, so without this every tick would announce the
 * same staged change again. One row per (account, transaction index): a change
 * at a new index is a new thing to be told about, and a rejected one never
 * comes back at the same index.
 */
export const announcedAccountChanges = pgTable(
  'announced_account_changes',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    settingsAddress: text('settings_address').notNull(),
    transactionIndex: bigint('transaction_index', {
      mode: 'bigint',
    }).notNull(),
    announcedAt: timestamp('announced_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('announced_account_changes_idx').on(
      table.settingsAddress,
      table.transactionIndex,
    ),
  ],
);

export const approvalSigners = pgTable(
  'approval_signers',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    subOrganizationId: text('sub_organization_id').notNull().unique(),
    /** S2's Solana address, which is what sits in the signer set. */
    address: text('address').notNull().unique(),
    /** The device key registered as this sub-org's authenticator. */
    hardwarePublicKey: text('hardware_public_key').notNull(),
    /**
     * Where the attestation proved that key lives.
     *
     * Kept because enrolment is resumable: a retry that reuses an already
     * attested key has no fresh attestation to read this out of, and answering
     * the Consumer with a guess about their own hardware would be worse than
     * not answering.
     */
    security: text('security'),
    /** Turnkey policy ids written onto the sub-organization at enrolment. */
    policyIds: jsonb('policy_ids').$type<string[]>(),
    /** Set when a rotation retired this device's signer. */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('approval_signers_user_device_idx').on(
      table.userId,
      table.hardwarePublicKey,
    ),
  ],
);

export const transfers = pgTable(
  'transfers',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    smartAccountId: text('smart_account_id')
      .notNull()
      .references(() => smartAccounts.id),
    intentId: text('intent_id').unique(),
    signature: text('signature'),
    /**
     * Which of several identical movements within the transaction this is.
     *
     * One signature can carry several transfers — a swap, a spend that also
     * moves SOL, a batched payout. Keyed on the signature alone they were all
     * the same row, so every leg after the first overwrote the one before it
     * and the Consumer saw a single arbitrary movement. The uniqueness key is
     * the leg's identity instead: signature, mint, both addresses, amount, and
     * this ordinal to separate legs that match on all of those.
     *
     * Deliberately not the leg's position in the transaction. The webhook
     * payload and the RPC replay order the same transaction's legs
     * differently, so a positional index would have the two paths disagree and
     * write the same movement twice.
     */
    legIndex: integer('leg_index').notNull().default(0),
    direction: transferDirectionEnum('direction').notNull(),
    mint: text('mint').notNull(),
    amountRaw: text('amount_raw').notNull(),
    fromAddress: text('from_address').notNull(),
    toAddress: text('to_address').notNull(),
    status: transferStatusEnum('status').notNull().default('PENDING'),
    slot: bigint('slot', { mode: 'bigint' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    submittedAt: timestamp('submitted_at'),
    confirmedAt: timestamp('confirmed_at'),
    failureReason: text('failure_reason'),
    /**
     * The mint's decimals, as the chain reported them on this transaction.
     *
     * Stored so a row can state its own amount. Reading decimals from what the
     * Consumer holds today breaks the moment they send a token away: the
     * lookup misses, a default takes over, and the history shows an amount out
     * by orders of magnitude.
     */
    decimals: integer('decimals'),
    /**
     * What the transfer was worth in USD, frozen at the moment it was first
     * indexed and never recomputed.
     *
     * Five SOL received when SOL was $100 is $500 forever, because that is
     * what changed hands. Re-pricing it on every read would rewrite the
     * Consumer's history every time the market moved.
     *
     * Null when nothing could price the mint.
     */
    usdValue: numeric('usd_value', { precision: 24, scale: 6 }),
    /**
     * When the price behind `usd_value` was observed.
     *
     * Recorded because it is not always `confirmed_at`: a transfer first
     * indexed by a backfill is stamped with the price at backfill time, which
     * is the closest thing available rather than the true historical rate. A
     * large gap between the two is the signal that the value is an
     * approximation.
     */
    usdPricedAt: timestamp('usd_priced_at'),
    // Activity linkage for Pay: a settlement transfer carries kind='payment'
    // and the payment_id it settled, correlated by signature at confirmation.
    kind: transferKindEnum('kind').notNull().default('transfer'),
    paymentId: text('payment_id').references((): AnyPgColumn => payments.id),
  },
  (table) => ({
    // Partial index powering the ReconcilerService poll: scans only
    // outstanding PENDING rows (CONFIRMED + FAILED rows do not appear in
    // this index).
    pendingIdx: index('transfers_pending_idx')
      .on(table.submittedAt)
      .where(sql`status = 'PENDING'`),
    smartAccountIdx: index('transfers_smart_account_idx').on(
      table.smartAccountId,
    ),
    signatureLegIdx: uniqueIndex('transfers_signature_leg_idx').on(
      table.signature,
      table.mint,
      table.fromAddress,
      table.toAddress,
      table.amountRaw,
      table.legIndex,
    ),
  }),
);

/**
 * tailer_state — per-wallet bookmark for the RPC tailer. One row per
 * wallet address; UPSERT keyed on wallet_address. `last_indexed_slot` is
 * updated by:
 *   - the webhook hot path on every CONFIRMED event (max(current, event.slot)),
 *   - the boot-time `streamConfirmedTransfers` replay that catches up
 *     missed events since the last bookmark.
 */
export const tailerState = pgTable('tailer_state', {
  walletAddress: text('wallet_address').primaryKey(),
  lastIndexedSlot: bigint('last_indexed_slot', { mode: 'bigint' })
    .notNull()
    .default(sql`0`),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// ---------- Pay domain ----------

/**
 * merchants — a Prydd Merchant record. display_name is what Checkout
 * renders; it is server-owned and never taken from the merchant page.
 * intent_ttl_minutes is a nullable per-Merchant override of the platform
 * intent-TTL default. allowed_origins is the postMessage origin allowlist,
 * populated when the Merchant API lands.
 */
export const merchants = pgTable('merchants', {
  businessProfile: jsonb('business_profile')
    .$type<Record<string, string>>()
    .notNull()
    .default({}),
  profileVersion: integer('profile_version').notNull().default(0),
  ownerProviderId: text('owner_provider_id').unique(),
  receivingWallet: text('receiving_wallet'),
  settlementTermsAcceptedAt: timestamp('settlement_terms_accepted_at'),
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  name: text('name').notNull(),
  displayName: text('display_name').notNull(),
  status: merchantStatusEnum('status').notNull().default('active'),
  category: merchantCategoryEnum('category').notNull().default('other'),
  intentTtlMinutes: integer('intent_ttl_minutes'),
  allowedOrigins: text('allowed_origins').array(),
  // KYB gates LIVE-mode key issuance only; test keys are never gated. Stamped
  // by the manual stage-2 ops action after off-system checks complete.
  kybStatus: kybStatusEnum('kyb_status').notNull().default('pending'),
  kybVerifiedAt: timestamp('kyb_verified_at'),
  // When the owner submitted their business details for verification review.
  // Distinct from settlement_terms: submission is the merchant asking to be
  // reviewed, and it is cleared to null on a resubmission after a rejection.
  kybSubmittedAt: timestamp('kyb_submitted_at'),
  // The profile_version that was submitted for review. Verification is bound to
  // it, and any profile edit clears it, so an operator can never stamp a
  // profile the owner changed after the reviewer read it.
  kybSubmittedVersion: integer('kyb_submitted_version'),
  // The reviewer's note stamped on a rejection, shown to the owner so a
  // resubmission can fix the named problem. Null while pending or verified.
  kybReviewNote: text('kyb_review_note'),
  // Per-Merchant revenue fields, both zero at pilot. flat_fee_bps is a flat
  // basis-point fee; fx_spread_bps is the spread booked on the naira
  // conversion at settlement. Whether both stack on one naira Payment is an
  // open commercial call, so both are carried as first-class fields.
  flatFeeBps: integer('flat_fee_bps').notNull().default(0),
  fxSpreadBps: integer('fx_spread_bps').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * A Merchant's logo, kept here rather than in object storage because logos are
 * small, few and read through one cached endpoint. An `upload` row is what the
 * owner chose; a `site` row is the icon found on their store, re-fetched once
 * it is stale, and a `site` row with no data remembers that none was found.
 */
export const merchantLogos = pgTable('merchant_logos', {
  merchantId: text('merchant_id')
    .primaryKey()
    .references(() => merchants.id, { onDelete: 'cascade' }),
  source: text('source').$type<'upload' | 'site'>().notNull(),
  contentType: text('content_type'),
  data: bytea('data'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * api_keys — hashed Merchant API keys. key_hash is the SHA-256 hex of the
 * full key; the raw key is never stored. fingerprint (prefix + last 4) is
 * the display-safe form for a console.
 */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    keyHash: text('key_hash').notNull().unique(),
    keyPrefix: text('key_prefix').notNull(),
    executionCluster: text('execution_cluster'),
    fingerprint: text('fingerprint').notNull(),
    /** Owner-supplied label so several keys are told apart in the portal. */
    name: text('name'),
    /**
     * The key this one replaced, set when a rotation issues a successor. It
     * lets the portal show a rotated key's lineage without a separate table.
     */
    rotatedFromId: text('rotated_from_id'),
    mode: apiKeyModeEnum('mode').notNull(),
    revokedAt: timestamp('revoked_at'),
    /**
     * When a rotation issued this key's successor, the old key stays valid
     * until this instant instead of being revoked outright, so a rotation whose
     * HTTP response is lost never takes a live integration offline: the caller
     * keeps working on the old key through the grace window while it adopts the
     * replacement. Null for a key that has not been rotated; the guard treats a
     * key with this set in the past as invalid.
     */
    rotationGraceUntil: timestamp('rotation_grace_until'),
    lastUsedAt: timestamp('last_used_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    merchantIdx: index('api_keys_merchant_idx').on(table.merchantId),
  }),
);

/**
 * payment_intents — a durable Payment intent. Rows survive restarts and
 * multiple instances; there is no in-memory intent state. The pi_ prefix
 * makes the id self-describing on the wire, and the id doubles as the
 * correlation id that traces the Payment across services. The NGN-display
 * columns are nullable until the FX quote adapter lands; amounts and rates
 * are strings, never float columns.
 */
export const paymentIntents = pgTable(
  'payment_intents',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => `pi_${createId()}`),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    consumerId: text('consumer_id').references(() => users.id),
    status: paymentIntentStatusEnum('status').notNull().default('created'),
    usdcSettlementRaw: text('usdc_settlement_raw').notNull(),
    /** Original API denomination; null preserves legacy USD-display USDC intents. */
    pricingCurrency: text('pricing_currency'),
    executionCluster: text('execution_cluster'),
    /** What the Merchant priced in, and the figure the Consumer is shown. */
    displayCurrency: text('display_currency').notNull(),
    displayAmountMinor: text('display_amount_minor').notNull(),
    fxRate: text('fx_rate'),
    fxSource: text('fx_source'),
    fxQuotedAt: timestamp('fx_quoted_at'),
    merchantReference: text('merchant_reference'),
    idempotencyKey: text('idempotency_key'),
    // The cluster/mode the intent was created under; devnet-safe default.
    mode: apiKeyModeEnum('mode').notNull().default('test'),
    // Merchant-supplied redirect targets, SSRF-validated at creation and
    // consumed by redirect-completion mode (the signing leg is the checkout
    // surface's; these are the stored base URLs).
    returnUrl: text('return_url'),
    cancelUrl: text('cancel_url'),
    expiresAt: timestamp('expires_at').notNull(),
    authorizedAt: timestamp('authorized_at'),
    /**
     * When Checkout handed this Payment to the Consumer's phone because it was
     * above the band one signature carries. The intent stays payable; this is
     * what lets the app find a Payment someone is waiting to finish.
     */
    approvalDeferredAt: timestamp('approval_deferred_at'),
    /** Merchant-supplied key/value pairs, echoed back on the intent and in webhooks. */
    metadata: jsonb('metadata').$type<Record<string, string>>(),
    /** The browser origin that opened Checkout for this intent, when known. */
    openerOrigin: text('opener_origin'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    deferredIdx: index('payment_intents_deferred_idx').on(
      table.consumerId,
      table.approvalDeferredAt,
    ),
    // Replays of the same merchant write must return the same intent
    // (Postgres treats NULL idempotency keys as distinct, so intents
    // created without a key are unconstrained).
    merchantIdemIdx: uniqueIndex('payment_intents_merchant_idem_idx').on(
      table.merchantId,
      table.executionCluster,
      table.idempotencyKey,
    ),
    // Old writers leave execution_cluster null during a rolling deploy. Keep
    // their idempotency domain unique until that compatibility path is retired.
    merchantLegacyIdemIdx: uniqueIndex(
      'payment_intents_merchant_legacy_idem_idx',
    )
      .on(table.merchantId, table.idempotencyKey)
      .where(
        sql`${table.executionCluster} IS NULL AND ${table.idempotencyKey} IS NOT NULL`,
      ),
    // Expiry sweep scans only unauthorized intents.
    expiryIdx: index('payment_intents_expiry_idx')
      .on(table.expiresAt)
      .where(sql`status = 'created'`),
    // Backs the portal's payment-history page: filter by merchant+cluster and
    // order by (created_at, id) desc, so a page is an index range scan rather
    // than a full scan-and-sort of the merchant's whole history.
    merchantHistoryIdx: index('payment_intents_merchant_history_idx').on(
      table.merchantId,
      table.executionCluster,
      table.createdAt,
      table.id,
    ),
  }),
);

/**
 * payment_attempts — a settlement attempt against an intent. message_base64
 * and tx_signature stay null until the settlement leg pins the transaction.
 * The partial unique index below is the double-spend guard.
 */
export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    intentId: text('intent_id')
      .notNull()
      .references(() => paymentIntents.id),
    status: paymentAttemptStatusEnum('status').notNull().default('authorized'),
    messageBase64: text('message_base64'),
    txSignature: text('tx_signature').unique(),
    blockhash: text('blockhash'),
    failureReason: text('failure_reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    // At most one live attempt per intent: a retry while one is in
    // flight fails at the database, not in application logic.
    liveAttemptIdx: uniqueIndex('payment_attempts_live_idx')
      .on(table.intentId)
      .where(sql`status IN ('authorized', 'settling')`),
    statusIdx: index('payment_attempts_status_idx').on(table.status),
    // The portal's payment-detail read finds the newest attempt for an intent
    // regardless of status; the partial live index cannot serve that, so index
    // (intent_id, created_at) to make it a lookup rather than a scan.
    intentIdx: index('payment_attempts_intent_idx').on(
      table.intentId,
      table.createdAt,
    ),
  }),
);

/**
 * payments — a completed Payment. refund_of_payment_id is a self-FK that
 * links a refund row back to the Payment it reverses; the linkage exists
 * from day one even though refunds are manual ops at pilot.
 */
export const payments = pgTable(
  'payments',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => `pay_${createId()}`),
    intentId: text('intent_id')
      .notNull()
      .unique()
      .references(() => paymentIntents.id),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    consumerId: text('consumer_id')
      .notNull()
      .references(() => users.id),
    usdcSettlementRaw: text('usdc_settlement_raw').notNull(),
    displayCurrency: text('display_currency').notNull(),
    displayAmountMinor: text('display_amount_minor').notNull(),
    txSignature: text('tx_signature').unique(),
    settledAt: timestamp('settled_at'),
    refundOfPaymentId: text('refund_of_payment_id').references(
      (): AnyPgColumn => payments.id,
    ),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    merchantIdx: index('payments_merchant_idx').on(table.merchantId),
    consumerIdx: index('payments_consumer_idx').on(table.consumerId),
  }),
);

/**
 * sessions — merchant-scoped opaque Sessions. token_hash is the SHA-256 of
 * the raw token; the raw token is never stored. The token rotates in place
 * on use (hash overwritten) while the row identity stays stable, so
 * revocation and listing survive rotation. expires_at is the absolute
 * lifetime; the sliding inactivity window is enforced against last_used_at.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    tokenHash: text('token_hash').notNull().unique(),
    consumerId: text('consumer_id')
      .notNull()
      .references(() => users.id),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    issuingIntentId: text('issuing_intent_id').references(
      () => paymentIntents.id,
    ),
    uaHint: text('ua_hint'),
    lastUsedAt: timestamp('last_used_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    consumerIdx: index('sessions_consumer_idx').on(table.consumerId),
    merchantConsumerIdx: index('sessions_merchant_consumer_idx').on(
      table.merchantId,
      table.consumerId,
    ),
  }),
);

/**
 * webhook_endpoints — Merchant webhook destinations. Two concurrently valid
 * whsec_ secrets allow zero-downtime secret rotation. event_types null means
 * every event type is delivered.
 */
export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    url: text('url').notNull(),
    secretPrimary: text('secret_primary').notNull(),
    secretSecondary: text('secret_secondary'),
    /** After this the retired secret no longer signs; null means it never expires. */
    secondaryExpiresAt: timestamp('secondary_expires_at'),
    enabled: boolean('enabled').notNull().default(true),
    eventTypes: text('event_types').array(),
    // An endpoint delivers only events created under its own mode, so a test
    // endpoint never receives live events and vice versa.
    mode: apiKeyModeEnum('mode').notNull().default('test'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    merchantIdx: index('webhook_endpoints_merchant_idx').on(table.merchantId),
  }),
);

/**
 * webhook_deliveries — one row per delivery attempt. event_id is stable
 * across redeliveries so consumer-side dedup works; payload is the
 * JSON-serialized event snapshot; correlation_id ties the delivery back to
 * the Payment.
 */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    endpointId: text('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: text('payload').notNull(),
    correlationId: text('correlation_id').notNull(),
    attemptNo: integer('attempt_no').notNull().default(1),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    durationMs: integer('duration_ms'),
    status: webhookDeliveryStatusEnum('status').notNull().default('pending'),
    origin: webhookDeliveryOriginEnum('origin').notNull().default('event'),
    nextRetryAt: timestamp('next_retry_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    endpointIdx: index('webhook_deliveries_endpoint_idx').on(table.endpointId),
    eventIdx: index('webhook_deliveries_event_idx').on(table.eventId),
    // At most one automatic delivery per (endpoint, event); Kafka is
    // at-least-once, so re-consuming the same lifecycle event must not
    // enqueue a second delivery. Manual redeliveries are exempt.
    autoDeliveryIdx: uniqueIndex('webhook_deliveries_auto_idx')
      .on(table.endpointId, table.eventId)
      .where(sql`origin = 'event'`),
    // The retry sweep's scan: due failed rows and stale pending ones.
    retryIdx: index('webhook_deliveries_retry_idx').on(
      table.status,
      table.nextRetryAt,
    ),
    // The portal's payment-detail read filters deliveries by the intent's
    // correlation id and orders them newest-first; index both so it is a lookup
    // rather than a scan of the whole delivery table as history grows.
    correlationIdx: index('webhook_deliveries_correlation_idx').on(
      table.correlationId,
      table.createdAt,
    ),
    // Backs the portal's per-endpoint delivery diagnostics, paginated by
    // (created_at, id) desc for one endpoint.
    endpointHistoryIdx: index('webhook_deliveries_endpoint_history_idx').on(
      table.endpointId,
      table.createdAt,
      table.id,
    ),
  }),
);

/**
 * settlement_accounts — per-Merchant settlement endpoints behind the
 * SettlementProvider layer (ADR 0015). This table is a READ MODEL: the
 * chain is the source of truth and a Merchant's owed balance is their
 * on-chain USDC balance (no pooled ledger). `address` is the classic-SPL
 * USDC token account settlements land in (the TransferChecked destination,
 * REQ-PLAIN-SPL). `provider`/`currency`/`provider_reference`/`payout_config`
 * are the polymorphic settlement reference; `authority_address` is the
 * attribution root the address is enumerable from (the Prydd authority for
 * direct-USDC, the Blockradar master wallet in Phase 8, null for a recorded
 * merchant-own address). Columns are nullable until provisioning completes.
 */
export const settlementAccounts = pgTable(
  'settlement_accounts',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    address: text('address'),
    provider: settlementProviderEnum('provider'),
    currency: text('currency'),
    providerReference: text('provider_reference'),
    payoutConfig: text('payout_config'),
    authorityAddress: text('authority_address'),
    executionCluster: text('execution_cluster'),
    provisionedAt: timestamp('provisioned_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    merchantClusterIdx: uniqueIndex(
      'settlement_accounts_merchant_cluster_idx',
    ).on(table.merchantId, table.executionCluster),
    addressClusterIdx: uniqueIndex(
      'settlement_accounts_address_cluster_idx',
    ).on(table.address, table.executionCluster),
  }),
);

/**
 * idempotency_keys — Stripe-semantics response snapshot for merchant-facing
 * writes. A replay of the same (merchant, key) with the same request body
 * returns the byte-identical stored response and never re-runs the write; a
 * reuse of the same key with a different body is a 409. request_hash is the
 * SHA-256 hex of the canonical request; response_body is the exact JSON
 * returned, replayed verbatim.
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    executionCluster: text('execution_cluster').notNull().default('legacy'),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status').notNull(),
    responseBody: text('response_body').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    merchantKeyIdx: uniqueIndex('idempotency_keys_merchant_key_idx').on(
      table.merchantId,
      table.executionCluster,
      table.idempotencyKey,
    ),
  }),
);

/**
 * refunds — an ops-initiated, partial-capable reversal of a succeeded
 * Payment. The reversal runs through Phase 4's SettlementProvider.reverse()
 * at the provider's live rate at refund time; provider_reference is the
 * reverse() signature. The payment<->refund linkage is preserved via
 * payment_id, and the durable row is written before the provider call so a
 * crash never loses a refund in flight.
 */
export const refunds = pgTable(
  'refunds',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => `rf_${createId()}`),
    paymentId: text('payment_id')
      .notNull()
      .references(() => payments.id),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    status: refundStatusEnum('status').notNull().default('pending'),
    amountUsdcRaw: text('amount_usdc_raw').notNull(),
    reason: text('reason'),
    providerReference: text('provider_reference'),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    paymentIdx: index('refunds_payment_idx').on(table.paymentId),
    // Data-layer backstop against a double refund: the same merchant
    // Idempotency-Key can create at most one refund row, so a concurrent
    // retry loses the insert (23505) before it can call provider.reverse().
    // NULL keys are distinct in Postgres, so keyless refunds are unconstrained.
    merchantIdemIdx: uniqueIndex('refunds_merchant_idem_idx').on(
      table.merchantId,
      table.idempotencyKey,
    ),
  }),
);

/**
 * settlement_offramps — the settlement adapter's own off-ramp lifecycle read
 * model (Phase 8). The provider column records which adapter owns the row (the
 * settlement provider layer has no off-ramp table to write through, so this
 * stays local to the adapter). `signature` is the Consumer->endpoint
 * settlement tx signature and the money-safety idempotency key for a
 * 'settlement' row (partial-unique index below) so the convert-payout cannot
 * double-fire. `provider_ref` is the webhook correlation handle. Amounts,
 * rates, and the per-settlement FX spread (zero at pilot) are text — never
 * float columns.
 */
export const settlementOfframps = pgTable(
  'settlement_offramps',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => `so_${createId()}`),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    paymentId: text('payment_id').references((): AnyPgColumn => payments.id),
    provider: text('provider').notNull(),
    signature: text('signature'),
    providerRef: text('provider_ref').unique(),
    direction: text('direction').notNull(),
    usdcAmountRaw: text('usdc_amount_raw').notNull(),
    ngnAmountMinor: text('ngn_amount_minor'),
    fxRate: text('fx_rate'),
    fxSpreadRaw: text('fx_spread_raw'),
    status: offrampStatusEnum('status').notNull().default('pending'),
    failureReason: text('failure_reason'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    merchantIdx: index('settlement_offramps_merchant_idx').on(table.merchantId),
    // Money-safety: at most one settlement row per signature (partial unique
    // per the transfers_pending_idx precedent) so handleIncomingSettlement is
    // idempotent per signature and the convert-payout fires once.
    settlementSignatureIdx: uniqueIndex('settlement_offramps_signature_idx')
      .on(table.signature)
      .where(sql`direction = 'settlement'`),
    statusIdx: index('settlement_offramps_status_idx').on(table.status),
  }),
);

/**
 * admin_audit_log: one row per operator write from the internal console:
 * who (the Basic Auth user), what (freeze, unfreeze, redeliver), on which
 * target, and when. Append-only.
 */
/**
 * inbound_webhook_events records every provider delivery already acted on, so
 * a replayed delivery is a no-op before any row it would have touched.
 */
export const inboundWebhookEvents = pgTable(
  'inbound_webhook_events',
  {
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    receivedAt: timestamp('received_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('inbound_webhook_events_provider_event_idx').on(
      table.provider,
      table.eventId,
    ),
    index('inbound_webhook_events_received_idx').on(table.receivedAt),
  ],
);

export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    target: text('target'),
    at: timestamp('at').defaultNow().notNull(),
  },
  (table) => ({
    atIdx: index('admin_audit_log_at_idx').on(table.at),
  }),
);

/**
 * merchant_audit_log — an owner-visible trail of every sensitive self-serve
 * write a Merchant makes: profile edits, key issuance/rotation/revocation and
 * webhook endpoint changes. Separate from admin_audit_log (operator actions),
 * because this one is read back by the owner and is scoped to their Merchant;
 * an operator trail must never be exposed on the portal. Append-only. The
 * actor is the owner's provider identity, never a client-supplied id.
 */
export const merchantAuditLog = pgTable(
  'merchant_audit_log',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    merchantId: text('merchant_id')
      .notNull()
      .references(() => merchants.id),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    target: text('target'),
    metadata: jsonb('metadata').$type<Record<string, string>>(),
    at: timestamp('at').defaultNow().notNull(),
  },
  (table) => ({
    merchantAtIdx: index('merchant_audit_log_merchant_at_idx').on(
      table.merchantId,
      table.at,
    ),
  }),
);

// ---------- Relations ----------

export const usersRelations = relations(users, ({ one, many }) => ({
  smartAccount: one(smartAccounts, {
    fields: [users.id],
    references: [smartAccounts.userId],
  }),
  passkeyCredentials: many(passkeyCredentials),
}));

export const passkeyCredentialsRelations = relations(
  passkeyCredentials,
  ({ one }) => ({
    user: one(users, {
      fields: [passkeyCredentials.userId],
      references: [users.id],
    }),
  }),
);

export const smartAccountsRelations = relations(
  smartAccounts,
  ({ one, many }) => ({
    user: one(users, {
      fields: [smartAccounts.userId],
      references: [users.id],
    }),
    transfers: many(transfers),
  }),
);

export const transfersRelations = relations(transfers, ({ one }) => ({
  smartAccount: one(smartAccounts, {
    fields: [transfers.smartAccountId],
    references: [smartAccounts.id],
  }),
}));

export const merchantsRelations = relations(merchants, ({ many }) => ({
  apiKeys: many(apiKeys),
  paymentIntents: many(paymentIntents),
  sessions: many(sessions),
  webhookEndpoints: many(webhookEndpoints),
  settlementAccounts: many(settlementAccounts),
}));

export const paymentIntentsRelations = relations(
  paymentIntents,
  ({ one, many }) => ({
    merchant: one(merchants, {
      fields: [paymentIntents.merchantId],
      references: [merchants.id],
    }),
    attempts: many(paymentAttempts),
    payment: one(payments, {
      fields: [paymentIntents.id],
      references: [payments.intentId],
    }),
  }),
);

export const paymentAttemptsRelations = relations(
  paymentAttempts,
  ({ one }) => ({
    intent: one(paymentIntents, {
      fields: [paymentAttempts.intentId],
      references: [paymentIntents.id],
    }),
  }),
);

export const paymentsRelations = relations(payments, ({ one, many }) => ({
  intent: one(paymentIntents, {
    fields: [payments.intentId],
    references: [paymentIntents.id],
  }),
  merchant: one(merchants, {
    fields: [payments.merchantId],
    references: [merchants.id],
  }),
  refundOf: one(payments, {
    fields: [payments.refundOfPaymentId],
    references: [payments.id],
    relationName: 'refund',
  }),
  refunds: many(payments, { relationName: 'refund' }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  merchant: one(merchants, {
    fields: [sessions.merchantId],
    references: [merchants.id],
  }),
  consumer: one(users, {
    fields: [sessions.consumerId],
    references: [users.id],
  }),
}));

export const webhookEndpointsRelations = relations(
  webhookEndpoints,
  ({ many }) => ({
    deliveries: many(webhookDeliveries),
  }),
);

export const refundsRelations = relations(refunds, ({ one }) => ({
  payment: one(payments, {
    fields: [refunds.paymentId],
    references: [payments.id],
  }),
  merchant: one(merchants, {
    fields: [refunds.merchantId],
    references: [merchants.id],
  }),
}));

// Isolated developer simulation: never reconciled into consumer bank/chain balances.
export const fiatUnifiedWallets = pgTable('fiat_unified_wallets', {
  ownerId: text('owner_id')
    .primaryKey()
    .references(() => users.id),
  holdings: jsonb('holdings').notNull(),
  records: jsonb('records')
    .notNull()
    .default(sql`'[]'::jsonb`),
});

// Provider-created bank coordinates; separate from reconciled consumer holdings.
export const fiatBankAccounts = pgTable(
  'fiat_bank_accounts',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').notNull(),
    environment: text('environment').notNull(),
    status: text('status').notNull(),
    accountReference: text('account_reference').notNull(),
    account: jsonb('account'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('fiat_bank_accounts_owner_provider_env_key').on(
      table.ownerId,
      table.provider,
      table.environment,
    ),
    uniqueIndex('fiat_bank_accounts_provider_reference_key').on(
      table.provider,
      table.environment,
      table.accountReference,
    ),
    uniqueIndex('fiat_bank_accounts_active_number_key')
      .on(
        table.provider,
        table.environment,
        sql`(${table.account}->>'accountNumber')`,
      )
      .where(sql`${table.status} = 'active'`),
  ],
);

// Durable sandbox subsidiary transfers; separate from production execution journal.
export const fiatBankTransfers = pgTable(
  'fiat_bank_transfers',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id),
    sourceAccountId: text('source_account_id')
      .notNull()
      .references(() => fiatBankAccounts.id),
    destinationAccountId: text('destination_account_id')
      .notNull()
      .references(() => fiatBankAccounts.id),
    idempotencyKey: text('idempotency_key'),
    record: jsonb('record').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('fiat_bank_transfers_owner_key').on(
      table.ownerId,
      table.idempotencyKey,
    ),
  ],
);

// Naira a Consumer keeps with a provider that pools every deposit in one
// company balance. Rows are only ever added, and the balance is their sum.
export const fiatNairaLedger = pgTable(
  'fiat_naira_ledger',
  {
    id: uuid('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => fiatBankAccounts.id),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').notNull(),
    environment: text('environment').notNull(),
    kind: text('kind').notNull(),
    // Kobo, signed: money in is positive.
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    evidenceReference: text('evidence_reference').notNull(),
    providerReference: text('provider_reference'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // One provider transaction moves a balance once, however often it is reported.
    uniqueIndex('fiat_naira_ledger_evidence_key').on(
      table.provider,
      table.environment,
      table.kind,
      table.evidenceReference,
    ),
    index('fiat_naira_ledger_account_idx').on(
      table.accountId,
      table.occurredAt,
    ),
    check(
      'fiat_naira_ledger_environment_check',
      sql`${table.environment} IN ('sandbox', 'production')`,
    ),
    check('fiat_naira_ledger_amount_check', sql`${table.amountMinor} <> 0`),
    check(
      'fiat_naira_ledger_deposit_check',
      sql`${table.kind} <> 'deposit' OR ${table.amountMinor} > 0`,
    ),
  ],
);

/** Transactional authorization headroom, keyed by Consumer and UTC window. */
export const capacityCounters = pgTable(
  'capacity_counters',
  {
    key: text('key').primaryKey(),
    count: integer('count').notNull(),
    totalRaw: numeric('total_raw', { precision: 78, scale: 0 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    expiresAtIdx: index('capacity_counters_expires_at_idx').on(table.expiresAt),
  }),
);

export const SUPPORT_TOPICS = [
  'account_access',
  'payments',
  'earn_swap',
  'other',
] as const;
export type SupportTopic = (typeof SUPPORT_TOPICS)[number];

export const SUPPORT_REQUEST_STATUSES = ['open', 'closed'] as const;
export type SupportRequestStatus = (typeof SUPPORT_REQUEST_STATUSES)[number];

export const APP_PLATFORMS = ['ios', 'android'] as const;
export type AppPlatform = (typeof APP_PLATFORMS)[number];

/**
 * support_requests: what a Consumer wrote to the team from the app.
 *
 * The table is the record. The copy mailed to the support inbox is a
 * convenience on top of it, so a request is never lost to a mail outage.
 */
export const supportRequests = pgTable(
  'support_requests',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    topic: text('topic', { enum: SUPPORT_TOPICS }).notNull(),
    message: text('message').notNull(),
    /**
     * The contact address on the Account when the request was made, which is
     * where the reply was promised. Null when there was none, and blanked when
     * the Consumer deletes their account.
     */
    contactEmail: text('contact_email'),
    appVersion: text('app_version'),
    platform: text('platform', { enum: APP_PLATFORMS }),
    status: text('status', { enum: SUPPORT_REQUEST_STATUSES })
      .notNull()
      .default('open'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [
    index('support_requests_user_time_idx').on(table.userId, table.createdAt),
    index('support_requests_created_idx').on(table.createdAt),
    check(
      'support_requests_status_check',
      sql`${table.status} IN ('open', 'closed')`,
    ),
  ],
);

/** feedback: what a Consumer told the team about the app, unprompted. */
export const feedback = pgTable(
  'feedback',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    message: text('message').notNull(),
    /** One to five, or null when they wrote without rating. */
    rating: integer('rating'),
    appVersion: text('app_version'),
    platform: text('platform', { enum: APP_PLATFORMS }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('feedback_user_time_idx').on(table.userId, table.createdAt),
    index('feedback_created_idx').on(table.createdAt),
    check('feedback_rating_check', sql`${table.rating} BETWEEN 1 AND 5`),
  ],
);

/** Confirmed Earn cash/share deltas, plus the immutable broadcast for retries. */
export const earnOperations = pgTable(
  'earn_operations',
  {
    signature: text('signature').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<'kamino' | 'jupiter'>().notNull(),
    /** The lent asset's mint; wrapped SOL stands for native SOL. */
    mint: text('mint').notNull(),
    action: text('action').$type<'deposit' | 'redeem'>().notNull(),
    status: text('status')
      .$type<'pending' | 'confirmed' | 'failed'>()
      .notNull()
      .default('pending'),
    vault: text('vault').notNull(),
    wire: text('wire'),
    messageHash: text('message_hash').notNull().unique(),
    quote: jsonb('quote').$type<Record<string, string | number>>().notNull(),
    blockHeight: integer('block_height').notNull(),
    /** The vault's change in the lent asset, in that asset's base units. */
    cashDeltaRaw: text('cash_delta_raw'),
    shareDeltaRaw: text('share_delta_raw'),
    /** USD value of the asset moved, priced at confirmation; null if unpriced. */
    usdValue: text('usd_value'),
    confirmedAt: timestamp('confirmed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({ userIdx: index('earn_operations_user_idx').on(table.userId) }),
);

/** One Earn position's closing value per UTC day, for the earnings chart. */
export const earnPositionSnapshots = pgTable(
  'earn_position_snapshots',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<'kamino' | 'jupiter'>().notNull(),
    mint: text('mint').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    /** In the asset's base units, like every amount on this row. */
    valueMinor: text('value_minor').notNull(),
    /** Deposits minus withdrawals as of this day. */
    netDepositedMinor: text('net_deposited_minor').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.userId, table.provider, table.mint, table.day],
    }),
  ],
);

/**
 * referral_codes: the one code a Consumer shares to bring someone to Prydd.
 *
 * Minted the first time they look at it rather than at sign-up, so Accounts
 * that predate referrals get one without a backfill, and sign-up stays the
 * same path it was.
 */
export const referralCodes = pgTable(
  'referral_codes',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id),
    code: text('code').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex('referral_codes_code_key').on(table.code)],
);

/**
 * referrals: who brought whom.
 *
 * Keyed by the referred Consumer, because each person is brought by at most
 * one other, and a retried claim must land on the row already there instead
 * of counting twice.
 */
export const referrals = pgTable(
  'referrals',
  {
    refereeUserId: text('referee_user_id')
      .primaryKey()
      .references(() => users.id),
    referrerUserId: text('referrer_user_id')
      .notNull()
      .references(() => users.id),
    /** The code as it was claimed, kept for support even if codes change. */
    code: text('code').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('referrals_referrer_idx').on(table.referrerUserId),
    check(
      'referrals_not_self_check',
      sql`${table.refereeUserId} <> ${table.referrerUserId}`,
    ),
  ],
);

/**
 * prydd_names: the public name a Consumer chose, e.g. `tolu`.
 *
 * The name is also `tolu.prydd.sns` on Solana, owned by the Consumer's vault,
 * and `tolu.prydd.co` on the web. The chain is the source of truth for where
 * a name points; this table is who asked for which name, so a name can be
 * held back, released when its Account closes, and refused twice.
 *
 * Rows are never deleted. A released name keeps its row with `released_at`,
 * which is what holds it back from someone else for a while.
 */
export const pryddNames = pgTable(
  'prydd_names',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    /** Lowercase label only: `tolu`, not `tolu.prydd.sns`. */
    name: text('name').notNull(),
    /** The vault the name was pointed at when it was claimed. */
    ownerAddress: text('owner_address').notNull(),
    /**
     * `claiming` while the transaction is in flight, `active` once it landed,
     * `released` once the name is off-chain again.
     */
    status: text('status').notNull(),
    claimSignature: text('claim_signature'),
    releaseSignature: text('release_signature'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('prydd_names_live_name_key')
      .on(table.name)
      .where(sql`${table.status} <> 'released'`),
    uniqueIndex('prydd_names_live_user_key')
      .on(table.userId)
      .where(sql`${table.status} <> 'released'`),
    index('prydd_names_released_idx').on(table.name, table.releasedAt),
    check(
      'prydd_names_status_check',
      sql`${table.status} IN ('claiming', 'active', 'released')`,
    ),
    check(
      'prydd_names_released_at_check',
      sql`(${table.status} = 'released') = (${table.releasedAt} IS NOT NULL)`,
    ),
  ],
);
