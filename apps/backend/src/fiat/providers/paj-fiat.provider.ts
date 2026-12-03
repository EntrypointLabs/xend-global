import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PajClient,
  PajRequestError,
  type PajTransaction,
} from '../../settlement/providers/paj/paj.client';
import type {
  FiatProvider,
  FiatQuoteSide,
  FiatReceiveToken,
  FiatRoute,
  FiatStatus,
  ProviderFiatOrder,
  ProviderFiatOrderStatus,
  ProviderFiatQuote,
} from '../fiat-provider.interface';
import { FiatError } from '../fiat.errors';
import { FiatReceiveTokens } from '../receive-tokens';
import {
  decimalToMinorFloor,
  fiatToUsdc,
  numberToDecimal,
  usdcForFiat,
  usdcToFiat,
} from '../rate-math';
import { payoutNarration } from './payout-narration';

const ROUTE_ID = 'paj:ngn-usdc';
const SEND_ROUTE_ID = 'paj:usdc-ngn';
// Rates are indicative and PAJ prices the order when it opens, so a quote is
// only a preview; it lives long enough to read and confirm.
const QUOTE_TTL_MS = 2 * 60_000;
const MIN_NAIRA = 100n;
// PAJ refuses larger single orders; the exact ceiling is theirs to change.
const MAX_NAIRA = 5_000_000n;
const DEFAULT_DEPOSIT_WINDOW_MINUTES = 30;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MIN_PAYOUT_NAIRA = 1_000n;
// PAJ lends a payout's deposit address from a shared pool and may hand it to
// another order two hours after it went unfunded. The app pays straight away,
// so a short window keeps a late payment well clear of that.
const PAYOUT_WINDOW_MS = 20 * 60_000;
// PAJ works out the USDC to send from its own rate when the order opens. More
// than this above the quote is refused rather than shown as a surprise.
const MAX_PAYOUT_DRIFT_BPS = 200n;
const MAX_PAYOUT_DRIFT_FLOOR_USDC = 500_000n;
const REFERENCE_ID = /^[A-Za-z0-9\-_.:]{1,128}$/;

/**
 * Both naira ramps. Receive: naira in through a bank account PAJ opens for one
 * order, and PAJ delivers the USDC straight to the Consumer's vault; given
 * another mint, PAJ swaps the USDC into it on delivery and takes the token
 * account's rent out of what it sends if the vault has none yet. Send: the
 * Account pays USDC to the order's deposit address with the ordinary signed
 * transfer, and PAJ pays naira into any Nigerian bank account. Prydd never
 * holds either leg.
 */
@Injectable()
export class PajFiatProvider implements FiatProvider {
  readonly name = 'paj';
  private readonly logger = new Logger(PajFiatProvider.name);

  constructor(
    private readonly paj: PajClient,
    private readonly config: ConfigService,
    @Optional() private readonly tokens?: FiatReceiveTokens,
  ) {}

  private configured(): boolean {
    return Boolean(this.config.get<string>('PAJ_API_KEY'));
  }

  /**
   * How long the app shows the account. PAJ keeps it open for 72 hours, so a
   * transfer made after this still lands; the window only stops the app from
   * offering details whose rate has gone stale.
   */
  private depositWindowMs(): number {
    const minutes = Number(
      this.config.get('FIAT_DEPOSIT_WINDOW_MINUTES') ??
        DEFAULT_DEPOSIT_WINDOW_MINUTES,
    );
    return (
      (Number.isFinite(minutes) && minutes > 0
        ? minutes
        : DEFAULT_DEPOSIT_WINDOW_MINUTES) * 60_000
    );
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async routes(): Promise<FiatRoute[]> {
    if (!this.configured()) return [];
    return [
      {
        id: ROUTE_ID,
        provider: this.name,
        direction: 'receive',
        environment: 'production',
        sourceCurrency: 'NGN',
        destinationCurrency: 'USDC',
        network: 'solana',
        quoteAvailable: true,
        orderAvailable: true,
        accountKinds: ['temporary'],
        holdsFiat: false,
        thirdPartyPayments: 'unknown',
        receiveAnyToken: true,
      },
      {
        id: SEND_ROUTE_ID,
        provider: this.name,
        direction: 'send',
        environment: 'production',
        sourceCurrency: 'USDC',
        destinationCurrency: 'NGN',
        network: 'solana',
        quoteAvailable: true,
        orderAvailable: true,
        accountKinds: [],
        holdsFiat: false,
        thirdPartyPayments: 'supported',
      },
    ];
  }

  async quote(
    route: FiatRoute,
    amountMinor: string,
    side: FiatQuoteSide = 'debit',
    receive?: FiatReceiveToken,
  ): Promise<ProviderFiatQuote> {
    if (route.id === SEND_ROUTE_ID) return this.payoutQuote(amountMinor, side);
    if (route.id !== ROUTE_ID || side !== 'debit') {
      throw new FiatError(
        'UNSUPPORTED_QUOTE',
        'Enter the naira amount you will send.',
      );
    }
    const kobo = BigInt(amountMinor);
    if (kobo % 100n !== 0n) {
      throw new FiatError('INVALID_AMOUNT', 'Use a whole naira amount.');
    }
    const naira = kobo / 100n;
    if (naira < MIN_NAIRA || naira > MAX_NAIRA) {
      throw new FiatError(
        'AMOUNT_OUT_OF_RANGE',
        `Send between ₦${MIN_NAIRA.toLocaleString('en-NG')} and ₦${MAX_NAIRA.toLocaleString('en-NG')}.`,
      );
    }
    const rates = await this.call(() => this.paj.getRates());
    const rate = numberToDecimal(rates.onRampRate.rate);
    const credit = fiatToUsdc(kobo, rate, 2);
    if (credit <= 0n) {
      throw new FiatError('INVALID_AMOUNT', 'Amount is too small.');
    }
    const usdc = {
      currency: 'USDC',
      amountMinor: credit.toString(),
      decimals: 6,
    } as const;
    return {
      reference: `paj-rate-${rates.onRampRate.createdAt}`,
      expiresAt: new Date(Date.now() + QUOTE_TTL_MS).toISOString(),
      debit: { currency: 'NGN', amountMinor, decimals: 2 },
      ...(receive
        ? {
            credit: await this.estimate(credit, receive),
            usdcEquivalent: usdc,
          }
        : { credit: usdc }),
      fees: [],
      fields: [],
      paymentStep: 'manual_transfer',
    };
  }

  private async estimate(usdcMinor: bigint, token: FiatReceiveToken) {
    if (!this.tokens) {
      throw new FiatError(
        'NO_PRICE',
        `We can't price ${token.symbol} right now. Try another token.`,
      );
    }
    return {
      currency: token.symbol,
      amountMinor: (await this.tokens.estimate(usdcMinor, token)).toString(),
      decimals: token.decimals,
      mint: token.mint,
      estimated: true as const,
    };
  }

  async createOrder(
    input: Parameters<FiatProvider['createOrder']>[0],
  ): Promise<ProviderFiatOrder> {
    if (input.route.id === SEND_ROUTE_ID) return this.createPayout(input);
    if (!SOLANA_ADDRESS.test(input.destinationAddress)) {
      throw new FiatError(
        'ACCOUNT_NOT_READY',
        'Your Account is still being set up.',
        409,
      );
    }
    const naira = Number(BigInt(input.quote.debit.amountMinor) / 100n);
    const { credit } = input.quote;
    const mint = 'mint' in credit ? credit.mint : undefined;
    const placed = await this.call(() =>
      this.paj.createOnramp({
        fiatAmount: naira,
        recipient: input.destinationAddress,
        webhookURL: input.webhookUrl,
        externalUserId: input.externalUserId,
        ...(mint ? { mint } : {}),
      }),
    );
    const accountNumber = placed.accountNumber?.trim() ?? '';
    // Incomplete bank details must never be shown: someone could pay into them.
    if (
      !/^\d{10}$/.test(accountNumber) ||
      !placed.bank?.trim() ||
      !placed.accountName?.trim() ||
      placed.fiatAmount == null
    ) {
      this.logger.error(`paj.onramp incomplete account order=${placed.id}`);
      throw new FiatError(
        'PROVIDER_RESPONSE_INVALID',
        'We could not set up your deposit. Nothing was charged.',
        502,
      );
    }
    const transferKobo = decimalToMinorFloor(
      numberToDecimal(placed.fiatAmount),
      2,
    );
    return {
      reference: placed.id,
      status: 'awaiting_payment',
      instructions: {
        kind: 'bank_transfer',
        message: 'Transfer this exact amount once, from any Nigerian bank.',
        accountNumber,
        bankName: placed.bank.trim(),
        accountName: placed.accountName.trim(),
        transferAmount: {
          currency: 'NGN',
          amountMinor: transferKobo.toString(),
          decimals: 2,
        },
        expiresAt: new Date(Date.now() + this.depositWindowMs()).toISOString(),
      },
    };
  }

  /**
   * Prices a bank payout at PAJ's business off-ramp rate. PAJ prices the order
   * again when the USDC arrives, but its rates move once an hour and the app
   * pays within seconds, so the quote and the payout almost always agree.
   */
  private async payoutQuote(
    amountMinor: string,
    side: FiatQuoteSide,
  ): Promise<ProviderFiatQuote> {
    const rates = await this.call(() => this.paj.getRates());
    const rate = numberToDecimal(rates.offRampRate.rate);
    const amount = BigInt(amountMinor);
    let usdc: bigint;
    let kobo: bigint;
    if (side === 'credit') {
      if (amount % 100n !== 0n) {
        throw new FiatError('INVALID_AMOUNT', 'Use a whole naira amount.');
      }
      kobo = amount;
      usdc = usdcForFiat(kobo, rate, 2);
    } else {
      usdc = amount;
      // PAJ pays whole naira, so the payout is the naira this USDC covers.
      kobo = (usdcToFiat(usdc, rate, 2) / 100n) * 100n;
    }
    const naira = kobo / 100n;
    if (naira < MIN_PAYOUT_NAIRA || naira > MAX_NAIRA) {
      throw new FiatError(
        'AMOUNT_OUT_OF_RANGE',
        naira < MIN_PAYOUT_NAIRA
          ? 'The smallest bank transfer is ₦1,000.'
          : `Send at most ₦${MAX_NAIRA.toLocaleString('en-NG')}.`,
      );
    }
    return {
      reference: `paj-offramp-rate-${rates.offRampRate.createdAt}`,
      expiresAt: new Date(Date.now() + QUOTE_TTL_MS).toISOString(),
      debit: { currency: 'USDC', amountMinor: usdc.toString(), decimals: 6 },
      credit: { currency: 'NGN', amountMinor: kobo.toString(), decimals: 2 },
      fees: [],
      fields: [
        { key: 'bankCode', label: 'Bank', type: 'text', required: true },
        {
          key: 'accountNumber',
          label: 'Account number',
          type: 'text',
          required: true,
        },
        { key: 'narration', label: 'Note', type: 'text', required: false },
      ],
      paymentStep: 'account_transfer',
    };
  }

  private async createPayout(
    input: Parameters<FiatProvider['createOrder']>[0],
  ): Promise<ProviderFiatOrder> {
    const bankCode = input.fields.bankCode?.trim() ?? '';
    const accountNumber = input.fields.accountNumber?.trim() ?? '';
    if (!bankCode || !/^\d{10}$/.test(accountNumber)) {
      throw new FiatError(
        'INVALID_FIELDS',
        'Enter a 10-digit account number and choose a bank.',
      );
    }
    const quoted = BigInt(input.quote.debit.amountMinor);
    const naira = Number(BigInt(input.quote.credit.amountMinor) / 100n);
    const placed = await this.call(
      () =>
        this.paj.createOfframp({
          fiatAmount: naira,
          bankCode,
          accountNumber,
          narration: payoutNarration(input.fields.narration),
          ...(REFERENCE_ID.test(input.idempotencyKey)
            ? { referenceId: input.idempotencyKey }
            : {}),
          webhookURL: input.webhookUrl,
          externalUserId: input.externalUserId,
        }),
      'Our naira partner could not take this transfer. Nothing was sent.',
    );
    const address = placed.address?.trim() ?? '';
    const deposit =
      placed.amount == null
        ? 0n
        : decimalToMinorFloor(numberToDecimal(placed.amount), 6);
    // The Consumer never sees this order's address, so it can never be
    // funded: a refusal, not an uncertain order, and it holds no allowance.
    if (
      !SOLANA_ADDRESS.test(address) ||
      deposit <= 0n ||
      deposit > quoted + maxDrift(quoted)
    ) {
      this.logger.error(`paj.offramp unusable funding order=${placed.id}`);
      throw new FiatError(
        'PROVIDER_REFUSED',
        'The payout could not be priced. Nothing was sent.',
      );
    }
    return {
      reference: placed.id,
      status: 'awaiting_payment',
      instructions: {
        kind: 'crypto_transfer',
        message: 'Send this exact USDC from your Account to start the payout.',
        depositAddress: address,
        depositAmount: {
          currency: 'USDC',
          amountMinor: deposit.toString(),
          decimals: 6,
        },
        payoutAccountName: placed.accountName?.trim() || 'Account holder',
        payoutBankCode: bankCode,
        ...(placed.bank?.trim() ? { payoutBankName: placed.bank.trim() } : {}),
        payoutAccountNumber: accountNumber,
        expiresAt: new Date(Date.now() + PAYOUT_WINDOW_MS).toISOString(),
      },
    };
  }

  async getOrder(reference: string): Promise<ProviderFiatOrderStatus | null> {
    const transaction = await this.call(() =>
      this.paj.getTransaction(reference),
    );
    if (!transaction) return null;
    const status = pajStatus(transaction);
    return {
      reference,
      status,
      ...(transaction.signature ? { signature: transaction.signature } : {}),
      // PAJ prices a payout again when the USDC lands, so the naira it paid
      // can differ from the quote.
      ...(status === 'completed' && transaction.fiatAmount != null
        ? {
            fiatPaid: {
              currency: 'NGN' as const,
              amountMinor: decimalToMinorFloor(
                numberToDecimal(transaction.fiatAmount),
                2,
              ).toString(),
              decimals: 2 as const,
            },
          }
        : {}),
    };
  }

  private async call<T>(
    work: () => Promise<T>,
    refused = 'Our naira partner could not take this deposit. Nothing was charged.',
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof FiatError) throw error;
      if (
        error instanceof PajRequestError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        this.logger.warn(`paj refused: ${error.message}`);
        throw new FiatError(
          error.status === 403 ? 'VERIFICATION_REQUIRED' : 'PROVIDER_REFUSED',
          error.status === 403 ? 'Verify your identity to continue.' : refused,
          error.status === 403 ? 403 : 422,
        );
      }
      // A timeout or 5xx may have created the order; the service records that
      // as needs_attention instead of offering a second set of details.
      throw error;
    }
  }
}

function maxDrift(usdc: bigint): bigint {
  const share = (usdc * MAX_PAYOUT_DRIFT_BPS) / 10_000n;
  return share > MAX_PAYOUT_DRIFT_FLOOR_USDC
    ? share
    : MAX_PAYOUT_DRIFT_FLOOR_USDC;
}

/**
 * ERROR means PAJ took the money but has not finished the other leg; its
 * support resolves it and orders have landed after it, so it is not a
 * failure. PAJ never sends a payout's USDC back on its own.
 */
export function pajStatus(transaction: PajTransaction): FiatStatus {
  switch (transaction.status.toUpperCase()) {
    case 'INIT':
      return 'awaiting_payment';
    case 'PAID':
    case 'PROCESSING':
      return 'processing';
    case 'COMPLETED':
      return 'completed';
    case 'ERROR':
      return 'needs_attention';
    case 'FAILED':
    case 'CANCELLED':
      return 'failed';
    default:
      return 'needs_attention';
  }
}
