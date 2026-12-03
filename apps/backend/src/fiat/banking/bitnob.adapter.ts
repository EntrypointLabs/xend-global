import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { asProviderRecord, parseExactProviderJson } from '../provider-http';
import { decimalToMinor, minorToDecimal } from '../fiat-money';
import { decimalToMinorFloor } from '../rate-math';
import {
  BankAccountRefused,
  type BankAccountRefusalReason,
} from './account-refusal';
import type {
  BankAccount,
  BankAccountProvider,
  BankOperationStatus,
} from './banking-provider.interface';

export interface BitnobConfig {
  clientId: string;
  clientSecret: string;
  baseUrl?: string;
}
export type BitnobTransport = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export class BitnobError extends Error {
  constructor(
    readonly code: string,
    /**
     * True when the provider may have acted on the request. The caller may
     * only look the operation up, or send it again under the same reference.
     */
    readonly uncertain = false,
  ) {
    super(code);
    this.name = 'BitnobError';
  }
}

export interface BitnobDeposit {
  transactionId: string;
  virtualAccountId: string;
  amountMinor: string;
  currency: 'NGN';
  status: BankOperationStatus;
  reference: string;
  createdAt: string;
}
export interface BitnobConversionQuote {
  reference: string;
  /** The naira amount as it was sent, which the order has to repeat exactly. */
  quantity: string;
  price: string;
  expiresAt: string;
  debitNgnMinor: string;
  creditUsdcMinor: string;
}
export interface BitnobConversion {
  providerReference: string;
  status: BankOperationStatus;
  /** USDC credited to the company balance; null until the order has filled. */
  creditUsdcMinor: string | null;
}
export interface BitnobWithdrawal {
  reference: string;
  providerReference: string;
  status: BankOperationStatus;
  amountMinor: string;
  feeMinor: string | null;
}
export interface BitnobBalance {
  currency: 'NGN' | 'USDC';
  availableMinor: string;
  pendingMinor: string;
  totalMinor: string;
  observedAt: string;
}
export type BitnobEvent =
  | {
      kind: 'deposit';
      eventId: string;
      virtualAccountId: string;
      transactionId: string;
      reference: string;
      amountMinor: string;
    }
  | {
      kind: 'conversion';
      eventId: string;
      reference: string;
      status: 'succeeded' | 'failed';
    }
  | {
      kind: 'withdrawal';
      eventId: string;
      reference: string;
      status: 'succeeded' | 'failed';
      /** The Solana transaction, once the transfer has landed. */
      signature: string | null;
    }
  | { kind: 'ignored'; eventId: string; event: string };

const BASE_URL = 'https://api.bitnob.com';
const TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;
const DEPOSIT_SCAN_PAGES = 10;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
const UNITS = /^(0|[1-9]\d{0,29})$/;
const DECIMAL = /^\d+(\.\d+)?$/;
// Bitnob is moving companies to new error codes one at a time, so either
// spelling can arrive for the same failure.
const RENAMED_CODES: Record<string, string> = {
  PROVIDER_ERROR: 'PROCESSING_ERROR',
  BVN_PROVIDER_UNAVAILABLE: 'BVN_VERIFICATION_UNAVAILABLE',
};
const ACCOUNT_REFUSALS: Record<string, BankAccountRefusalReason> = {
  BITNOB_VIRTUAL_ACCOUNT_INVALID_INPUT: 'identity_mismatch',
  BITNOB_VALIDATION_ERROR: 'identity_incomplete',
  BITNOB_BAD_REQUEST: 'identity_incomplete',
  BITNOB_BVN_VERIFICATION_UNAVAILABLE: 'verification_unavailable',
  BITNOB_FEATURE_NOT_ENABLED: 'unavailable',
  BITNOB_ORG_NOT_ACTIVE: 'unavailable',
  BITNOB_PROCESSING_ERROR: 'provider_refused',
};
const TRADE_STATUS: Record<string, BankOperationStatus> = {
  filled: 'succeeded',
  pending: 'pending',
  rejected: 'failed',
  cancelled: 'failed',
  failed: 'failed',
};
const DEPOSIT_STATUS: Record<string, BankOperationStatus> = {
  completed: 'succeeded',
  pending: 'pending',
  failed: 'failed',
};
const LEDGER_STATE: Record<string, BankOperationStatus> = {
  SETTLED: 'succeeded',
  PENDING: 'pending',
  FAILED: 'failed',
};

function record(value: unknown): Record<string, unknown> {
  return asProviderRecord(
    value,
    () => new BitnobError('BITNOB_INVALID_RESPONSE'),
  );
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512)
    throw new BitnobError('BITNOB_INVALID_RESPONSE');
  return value;
}
function required(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512)
    throw new BitnobError('BITNOB_INVALID_REQUEST');
  return value;
}
function units(value: unknown): string {
  if (typeof value !== 'string' || !UNITS.test(value))
    throw new BitnobError('BITNOB_INVALID_AMOUNT');
  return value;
}
function positiveUnits(value: unknown): string {
  const amount = units(value);
  if (amount === '0') throw new BitnobError('BITNOB_INVALID_AMOUNT');
  return amount;
}
function decimal(value: unknown): string {
  if (typeof value !== 'string' || !DECIMAL.test(value))
    throw new BitnobError('BITNOB_INVALID_AMOUNT');
  return value;
}
function fold(value: unknown): string {
  return typeof value === 'string'
    ? value
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase()
    : '';
}
function errorCode(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return null;
  const row = payload as Record<string, unknown>;
  const nested =
    row.error && typeof row.error === 'object'
      ? (row.error as Record<string, unknown>)
      : null;
  const code = typeof row.code === 'string' ? row.code : nested?.code;
  if (typeof code !== 'string' || !ERROR_CODE.test(code)) return null;
  return RENAMED_CODES[code] ?? code;
}
function nigerianMobile(value: string): string | null {
  const match = /^(?:\+?234|0)?([789][01]\d{8})$/.exec(
    value.replace(/[\s()-]/g, ''),
  );
  return match ? match[1] : null;
}
function calendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

/**
 * Bitnob's Business API: a permanent naira account per Consumer, naira to
 * USDC conversion, and USDC sent to a Solana address. Deposits credit the
 * company's balance, never a per-Consumer one, so attribution and any naira
 * a Consumer keeps are Prydd's to record.
 *
 * Sandbox and live share one host and the credentials choose between them,
 * so every call first confirms the keys are sandbox keys. Live keys are
 * refused outright. This class never retries a write.
 */
export class BitnobAdapter implements BankAccountProvider {
  readonly name = 'bitnob';
  readonly idempotentCreate = true;
  private readonly baseUrl: string;
  private sandboxConfirmed: Promise<void> | null = null;

  constructor(
    private readonly config: BitnobConfig,
    private readonly transport: BitnobTransport = fetch,
  ) {
    this.baseUrl = config.baseUrl ?? BASE_URL;
    if (this.baseUrl !== BASE_URL) throw new BitnobError('BITNOB_UNKNOWN_HOST');
    if (!config.clientId.trim() || !config.clientSecret.trim())
      throw new BitnobError('BITNOB_INCOMPLETE_AUTH');
  }

  async createAccount(
    input: Parameters<BankAccountProvider['createAccount']>[0],
  ): Promise<BankAccount> {
    const reference = required(input.accountReference);
    const phone = input.phoneNumber ? nigerianMobile(input.phoneNumber) : null;
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const email = input.email.trim().toLowerCase();
    if (
      !phone ||
      !firstName ||
      !lastName ||
      !email ||
      !input.bvn ||
      !/^\d{11}$/.test(input.bvn) ||
      !input.dateOfBirth ||
      !calendarDate(input.dateOfBirth)
    )
      throw new BankAccountRefused('identity_incomplete');
    const identity = {
      first_name: firstName,
      last_name: lastName,
      date_of_birth: input.dateOfBirth,
    };
    try {
      await this.confirmSandbox();
      const customer = await this.call('POST', '/api/customers', {
        email,
        customer_type: 'individual',
        ...identity,
        phone_number: phone,
        dial_code: '+234',
        id_type: 'bvn',
        id_number: input.bvn,
        country: 'NGA',
      });
      const customerId = text(customer.id);
      // Bitnob answers a create with any customer that already shares the
      // email, phone or BVN and ignores the rest of the request. Opening an
      // account on a record that is not wholly this person's would put their
      // account number under someone else's identity.
      if (
        fold(customer.email) !== email ||
        customer.phone_number !== phone ||
        customer.id_number !== input.bvn ||
        fold(customer.id_type) !== 'bvn'
      )
        throw new BankAccountRefused('details_in_use');
      if (
        fold(customer.first_name) !== fold(firstName) ||
        fold(customer.last_name) !== fold(lastName) ||
        customer.date_of_birth !== input.dateOfBirth
      ) {
        const updated = await this.call(
          'PUT',
          `/api/customers/${encodeURIComponent(customerId)}`,
          identity,
        );
        if (updated.id !== customerId)
          throw new BitnobError('BITNOB_CUSTOMER_MISMATCH', true);
      }
      const created = await this.call('POST', '/api/virtual-accounts', {
        reference,
        currency: 'NGN',
        customer_id: customerId,
      });
      return this.account(record(created.virtual_account), {
        reference,
        customerId,
        uncertain: true,
      });
    } catch (error) {
      const reason =
        error instanceof BitnobError && !error.uncertain
          ? ACCOUNT_REFUSALS[error.code]
          : undefined;
      if (reason) throw new BankAccountRefused(reason);
      throw error;
    }
  }

  async getAccount(providerAccountId: string): Promise<BankAccount> {
    await this.confirmSandbox();
    const data = await this.call(
      'GET',
      `/api/virtual-accounts/${encodeURIComponent(required(providerAccountId))}`,
    );
    const account = record(data.virtual_account);
    if (account.id !== providerAccountId)
      throw new BitnobError('BITNOB_ACCOUNT_MISMATCH');
    return this.account(account, { uncertain: false });
  }

  /**
   * The deposit as Bitnob records it against that account, or null when the
   * account has no such transaction. A webhook is only a prompt to call this.
   */
  async findDeposit(
    providerAccountId: string,
    transactionId: string,
  ): Promise<BitnobDeposit | null> {
    required(transactionId);
    const path = `/api/virtual-accounts/${encodeURIComponent(required(providerAccountId))}/transactions`;
    await this.confirmSandbox();
    for (let page = 0; page < DEPOSIT_SCAN_PAGES; page += 1) {
      const data = await this.call(
        'GET',
        `${path}?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
      );
      if (!Array.isArray(data.transactions))
        throw new BitnobError('BITNOB_INVALID_RESPONSE');
      const matches = data.transactions
        .map(record)
        .filter((row) => row.transaction_id === transactionId);
      // The ledger credits a transaction id once, so two rows under one id
      // would silently lose a deposit. Better to stop and be looked at.
      if (matches.length > 1) throw new BitnobError('BITNOB_DEPOSIT_AMBIGUOUS');
      if (matches.length === 1)
        return this.deposit(matches[0], providerAccountId);
      if (data.transactions.length < PAGE_SIZE) return null;
    }
    // Saying "no such deposit" past this point could discard real money.
    throw new BitnobError('BITNOB_DEPOSIT_SCAN_EXHAUSTED');
  }

  /**
   * The newest deposits on an account, whatever their state, for catching up
   * on any whose webhook never arrived.
   */
  async recentDeposits(providerAccountId: string): Promise<BitnobDeposit[]> {
    const path = `/api/virtual-accounts/${encodeURIComponent(required(providerAccountId))}/transactions`;
    await this.confirmSandbox();
    const data = await this.call('GET', `${path}?limit=${PAGE_SIZE}&offset=0`);
    if (!Array.isArray(data.transactions))
      throw new BitnobError('BITNOB_INVALID_RESPONSE');
    const deposits = data.transactions.map((item) =>
      this.deposit(record(item), providerAccountId),
    );
    const ids = new Set(deposits.map((deposit) => deposit.transactionId));
    if (ids.size !== deposits.length)
      throw new BitnobError('BITNOB_DEPOSIT_AMBIGUOUS');
    return deposits;
  }

  /** Credits a fixed test amount and fires the same webhook a transfer does. */
  async simulateDeposit(
    providerAccountId: string,
    idempotencyKey: string,
  ): Promise<{ transactionId: string; amountMinor: string }> {
    await this.confirmSandbox();
    const data = await this.call(
      'POST',
      `/api/virtual-accounts/${encodeURIComponent(required(providerAccountId))}/simulate-deposit`,
      { idempotency_key: required(idempotencyKey) },
    );
    const transaction = record(data.transaction);
    return {
      transactionId: text(transaction.transaction_id),
      amountMinor: positiveUnits(transaction.amount),
    };
  }

  /** Locks a price for selling exactly this much naira. Single use, short-lived. */
  async quoteNairaToUsdc(amountMinor: string): Promise<BitnobConversionQuote> {
    const quantity = minorToDecimal(positiveUnits(amountMinor), 2);
    await this.confirmSandbox();
    const data = await this.call('POST', '/api/trading/quotes', {
      base_currency: 'NGN',
      quote_currency: 'USDC',
      side: 'sell',
      quantity,
    });
    const quote = record(data.quote);
    const exchange = record(quote.exchange);
    const expiresAt = text(quote.expires_at);
    let debitNgnMinor: string;
    try {
      debitNgnMinor = decimalToMinor(decimal(exchange.send_quantity), 2);
    } catch {
      throw new BitnobError('BITNOB_QUOTE_MISMATCH');
    }
    const creditUsdcMinor = decimalToMinorFloor(
      decimal(exchange.receive_quantity),
      6,
    );
    if (
      exchange.send_currency !== 'NGN' ||
      exchange.receive_currency !== 'USDC' ||
      debitNgnMinor !== amountMinor ||
      creditUsdcMinor <= 0n ||
      !(Date.parse(expiresAt) > Date.now())
    )
      throw new BitnobError('BITNOB_QUOTE_MISMATCH');
    return {
      reference: text(quote.id),
      quantity,
      price: decimal(quote.price),
      expiresAt,
      debitNgnMinor,
      creditUsdcMinor: creditUsdcMinor.toString(),
    };
  }

  /**
   * Sells the quoted naira for USDC. Sending the same reference again returns
   * the first order, so that is how an uncertain attempt is resolved.
   */
  async convertNairaToUsdc(input: {
    reference: string;
    quote: BitnobConversionQuote;
  }): Promise<BitnobConversion> {
    await this.confirmSandbox();
    const data = await this.call('POST', '/api/trading/orders', {
      base_currency: 'NGN',
      quote_currency: 'USDC',
      side: 'sell',
      quantity: input.quote.quantity,
      price: input.quote.price,
      quote_id: required(input.quote.reference),
      reference: required(input.reference),
    });
    const order = record(data.order);
    if (order.reference !== input.reference)
      throw new BitnobError('BITNOB_CONVERSION_MISMATCH', true);
    return this.conversion(order, true);
  }

  /** Bitnob cannot look a naira order up by reference, only by its own id. */
  async getConversion(providerReference: string): Promise<BitnobConversion> {
    await this.confirmSandbox();
    const data = await this.call(
      'GET',
      `/api/trading/orders/${encodeURIComponent(required(providerReference))}`,
    );
    const order = record(data.order);
    if (order.id !== providerReference)
      throw new BitnobError('BITNOB_CONVERSION_MISMATCH');
    return this.conversion(order, false);
  }

  /**
   * Sends USDC from the company balance to a Solana address. A reference can
   * be used once; a repeat is refused with BITNOB_DUPLICATE_KEY_ERROR and the
   * first attempt is read back with getWithdrawal.
   */
  async withdrawUsdc(input: {
    reference: string;
    amountMinor: string;
    address: string;
  }): Promise<BitnobWithdrawal> {
    const amount = positiveUnits(input.amountMinor);
    if (!SOLANA_ADDRESS.test(input.address))
      throw new BitnobError('BITNOB_INVALID_ADDRESS');
    await this.confirmSandbox();
    const data = await this.call('POST', '/api/withdrawals', {
      amount,
      chain: 'solana',
      currency: 'USDC',
      reference: required(input.reference),
      to_address: input.address,
    });
    if (
      data.reference !== input.reference ||
      data.amount !== amount ||
      data.currency !== 'USDC' ||
      data.chain !== 'solana' ||
      data.address !== input.address
    )
      throw new BitnobError('BITNOB_WITHDRAWAL_MISMATCH', true);
    return {
      reference: input.reference,
      providerReference: text(data.transaction_id),
      status: data.status === 'pending' ? 'pending' : 'unknown',
      amountMinor: amount,
      feeMinor: null,
    };
  }

  /** Null when Bitnob has no transaction under that reference. */
  async getWithdrawal(reference: string): Promise<BitnobWithdrawal | null> {
    await this.confirmSandbox();
    let data: Record<string, unknown>;
    try {
      data = await this.call(
        'GET',
        `/api/transactions/${encodeURIComponent(required(reference))}`,
      );
    } catch (error) {
      if (error instanceof BitnobError && error.code === 'BITNOB_NOT_FOUND')
        return null;
      throw error;
    }
    if (
      data.reference !== reference ||
      data.currency !== 'USDC' ||
      (data.side !== undefined && data.side !== 'Debit')
    )
      throw new BitnobError('BITNOB_WITHDRAWAL_MISMATCH');
    return {
      reference,
      providerReference: text(data.transaction_id),
      status: LEDGER_STATE[String(data.state)] ?? 'unknown',
      amountMinor: positiveUnits(data.amount),
      feeMinor: data.fee === undefined ? null : units(data.fee),
    };
  }

  /** The whole company's balance. It is never one Consumer's money. */
  async companyBalance(currency: 'NGN' | 'USDC'): Promise<BitnobBalance> {
    await this.confirmSandbox();
    const data = await this.call('GET', `/api/balances/${currency}`);
    if (data.currency !== currency)
      throw new BitnobError('BITNOB_INVALID_RESPONSE');
    return {
      currency,
      availableMinor: units(data.available_balance),
      pendingMinor: units(data.pending_balance),
      totalMinor: units(data.total_balance),
      observedAt: new Date().toISOString(),
    };
  }

  private deposit(
    row: Record<string, unknown>,
    providerAccountId: string,
  ): BitnobDeposit {
    if (
      row.virtual_account_id !== providerAccountId ||
      row.type !== 'credit' ||
      row.currency !== 'NGN'
    )
      throw new BitnobError('BITNOB_DEPOSIT_MISMATCH');
    return {
      transactionId: text(row.transaction_id),
      virtualAccountId: providerAccountId,
      amountMinor: positiveUnits(row.amount),
      currency: 'NGN',
      status: DEPOSIT_STATUS[String(row.status)] ?? 'unknown',
      reference: text(row.reference),
      createdAt: text(row.created_at),
    };
  }

  private account(
    account: Record<string, unknown>,
    expected: { reference?: string; customerId?: string; uncertain: boolean },
  ): BankAccount {
    const mismatch = () =>
      new BitnobError('BITNOB_ACCOUNT_MISMATCH', expected.uncertain);
    if (
      (expected.reference !== undefined &&
        account.reference !== expected.reference) ||
      (expected.customerId !== undefined &&
        account.customer_id !== expected.customerId) ||
      fold(account.currency) !== 'ngn' ||
      typeof account.account_number !== 'string' ||
      !/^\d{10}$/.test(account.account_number) ||
      typeof account.customer_id !== 'string'
    )
      throw mismatch();
    if (account.status !== 'active')
      throw new BitnobError('BITNOB_ACCOUNT_NOT_ACTIVE', expected.uncertain);
    return {
      provider: this.name,
      reference: text(account.reference),
      accountNumber: account.account_number,
      accountName: text(account.account_name),
      bankName: text(account.bank_name),
      currency: 'NGN',
      custody: 'pooled',
      providerAccountId: text(account.id),
      providerCustomerId: account.customer_id,
    };
  }

  private conversion(
    order: Record<string, unknown>,
    uncertain: boolean,
  ): BitnobConversion {
    const pair = [order.base_currency, order.quote_currency].sort().join('/');
    if (pair !== 'NGN/USDC')
      throw new BitnobError('BITNOB_CONVERSION_MISMATCH', uncertain);
    const status = TRADE_STATUS[fold(order.status)] ?? 'unknown';
    const filled =
      typeof order.filled_quantity === 'string' &&
      DECIMAL.test(order.filled_quantity)
        ? decimalToMinorFloor(order.filled_quantity, 6)
        : 0n;
    // A fill that reports no USDC cannot be paid onward as a success.
    return {
      providerReference: text(order.id),
      status: status === 'succeeded' && filled <= 0n ? 'unknown' : status,
      creditUsdcMinor:
        status === 'succeeded' && filled > 0n ? filled.toString() : null,
    };
  }

  private confirmSandbox(): Promise<void> {
    this.sandboxConfirmed ??= this.call('GET', '/api/whoami')
      .then((identity) => {
        if (identity.environment !== 'sandbox')
          throw new BitnobError('BITNOB_LIVE_KEYS_REFUSED');
      })
      .catch((error: unknown) => {
        this.sandboxConfirmed = null;
        throw error;
      });
    return this.sandboxConfirmed;
  }

  private async call(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const write = method !== 'GET';
    const unreadable = () =>
      write
        ? new BitnobError('BITNOB_SUBMISSION_UNCERTAIN', true)
        : new BitnobError('BITNOB_UNAVAILABLE');
    // The signature covers these exact bytes, so the body is serialized once.
    const payload = body === undefined ? '' : JSON.stringify(body);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = randomBytes(16).toString('hex');
    const signature = createHmac('sha256', this.config.clientSecret)
      .update(`${this.config.clientId}:${timestamp}:${nonce}:${payload}`)
      .digest('hex');
    let response: Response;
    let parsed: unknown = null;
    try {
      response = await this.transport(`${this.baseUrl}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'X-Auth-Client': this.config.clientId,
          'X-Auth-Timestamp': timestamp,
          'X-Auth-Nonce': nonce,
          'X-Auth-Signature': signature,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: payload }),
      });
    } catch {
      throw unreadable();
    }
    try {
      parsed = parseExactProviderJson(
        await response.text(),
        () => new BitnobError('BITNOB_INVALID_RESPONSE'),
      );
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const code = errorCode(parsed);
      if (response.status === 401)
        throw new BitnobError('BITNOB_AUTH_REJECTED');
      // The identity check never ran, so nothing was opened.
      if (code === 'BVN_VERIFICATION_UNAVAILABLE')
        throw new BitnobError(`BITNOB_${code}`);
      if (response.status === 408 || response.status >= 500) throw unreadable();
      if (response.status === 404) throw new BitnobError('BITNOB_NOT_FOUND');
      if (response.status === 409)
        throw new BitnobError(`BITNOB_${code ?? 'CONFLICT'}`, write);
      if (response.status === 429) throw new BitnobError('BITNOB_RATE_LIMITED');
      throw new BitnobError(`BITNOB_${code ?? 'REQUEST_REJECTED'}`);
    }
    try {
      const envelope = record(parsed);
      if (envelope.success !== true) throw new Error('unsuccessful');
      return record(envelope.data);
    } catch {
      throw unreadable();
    }
  }
}

/** True only for the exact bytes Bitnob signed with the webhook secret. */
export function verifyBitnobWebhook(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac('sha512', secret).update(rawBody).digest('hex');
  const received = Buffer.from(signature.trim().toLowerCase(), 'utf-8');
  const wanted = Buffer.from(expected, 'utf-8');
  return received.length === wanted.length && timingSafeEqual(received, wanted);
}

/**
 * Reads a verified delivery. Trade amounts are left out on purpose: Bitnob
 * sends them as bare numbers in no stated unit, so the order is read back.
 */
export function parseBitnobEvent(rawBody: Buffer): BitnobEvent {
  const invalid = () => new BitnobError('BITNOB_INVALID_EVENT');
  try {
    const body = record(
      parseExactProviderJson(rawBody.toString('utf-8'), invalid),
    );
    const eventId = text(body.event_id);
    const event = text(body.event);
    const data = record(body.data);
    if (event === 'virtual_account.deposit.success') {
      // The same event also reports mobile money collections in other currencies.
      if (data.currency !== 'NGN') return { kind: 'ignored', eventId, event };
      return {
        kind: 'deposit',
        eventId,
        virtualAccountId: text(data.virtual_account_id),
        transactionId: text(data.transaction_id),
        reference: text(data.reference),
        amountMinor: positiveUnits(data.amount),
      };
    }
    if (event === 'trade.completed' || event === 'trade.failed')
      return {
        kind: 'conversion',
        eventId,
        reference: text(data.reference),
        status: event === 'trade.completed' ? 'succeeded' : 'failed',
      };
    if (event === 'transfer.success' || event === 'transfer.failed')
      return {
        kind: 'withdrawal',
        eventId,
        reference: text(data.reference),
        status: event === 'transfer.success' ? 'succeeded' : 'failed',
        signature:
          typeof data.hash === 'string' && data.hash ? data.hash : null,
      };
    return { kind: 'ignored', eventId, event };
  } catch {
    throw invalid();
  }
}
