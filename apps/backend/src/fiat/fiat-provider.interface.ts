/** Prydd-owned wire/domain vocabulary. Provider payloads never cross this boundary. */
export const FIAT_PROVIDERS = Symbol('FIAT_PROVIDERS');
export type FiatDirection = 'receive' | 'send';
export type FiatStatus =
  | 'creating'
  | 'awaiting_payment'
  | 'processing'
  | 'completed'
  | 'expired'
  | 'failed'
  | 'needs_attention'
  | 'return_pending'
  | 'returned';
export interface FiatRoute {
  id: string;
  provider: string;
  direction: FiatDirection;
  environment: 'simulation' | 'sandbox' | 'production';
  sourceCurrency: 'NGN' | 'USDC';
  destinationCurrency: 'NGN' | 'USDC';
  network: 'solana';
  quoteAvailable: boolean;
  orderAvailable: boolean;
  accountKinds: ('temporary' | 'permanent')[];
  holdsFiat: boolean;
  thirdPartyPayments: 'supported' | 'unsupported' | 'unknown';
  /**
   * The provider can deliver any token from the Swap list instead of USDC,
   * converting the USDC itself, so what arrives is only estimated up front.
   */
  receiveAnyToken?: boolean;
}
export interface FiatField {
  key: string;
  label: string;
  type: 'text' | 'select';
  required: boolean;
  options?: { value: string; label: string }[];
}
export interface FiatMoney {
  currency: 'NGN' | 'USDC';
  amountMinor: string;
  decimals: 2 | 6;
}
/** A Swap token the Consumer chose to receive instead of USDC. */
export interface FiatReceiveToken {
  mint: string;
  symbol: string;
  decimals: number;
}
/** What a deposit delivers when it is not USDC: `currency` is the token's symbol. */
export interface TokenMoney {
  currency: string;
  amountMinor: string;
  decimals: number;
  mint: string;
  /** The provider converts at delivery, so the amount can differ slightly. */
  estimated: true;
}
export interface ProviderFiatQuote {
  reference: string;
  expiresAt: string;
  debit: FiatMoney;
  credit: FiatMoney | TokenMoney;
  /** The USDC the order is priced in, when the credit is another token. */
  usdcEquivalent?: FiatMoney;
  fees: FiatMoney[];
  fields: FiatField[];
  /** account_transfer: the Consumer's Account sends USDC to the order's deposit address. */
  paymentStep:
    | 'manual_transfer'
    | 'account_transfer'
    | 'redirect'
    | 'simulation';
}
export interface FiatInstructions {
  kind: 'simulation' | 'bank_transfer' | 'crypto_transfer' | 'redirect';
  message: string;
  accountNumber?: string;
  bankName?: string;
  accountName?: string;
  /** The exact naira the sender's bank must transfer, for bank_transfer. */
  transferAmount?: FiatMoney;
  /** Where the Account sends USDC for crypto_transfer, valid for this order only. */
  depositAddress?: string;
  depositAmount?: FiatMoney;
  /** Resolved payout beneficiary, for a send. */
  payoutAccountName?: string;
  /** The beneficiary's bank, so Activity can still name it after the order ends. */
  payoutBankCode?: string;
  payoutBankName?: string;
  payoutAccountNumber?: string;
  expiresAt?: string;
  url?: string;
}
export interface ProviderFiatOrder {
  reference: string;
  status: FiatStatus;
  instructions: FiatInstructions;
}
/** A provider's current word on an order. Instructions are kept from creation. */
export interface ProviderFiatOrderStatus {
  reference: string;
  status: FiatStatus;
  /** On-chain signature of the USDC leg, when the provider reports one. */
  signature?: string;
  /** On-chain signature of the USDC sent back, for a returned order. */
  refundSignature?: string;
  /** The fiat actually paid out, when the provider settled at its own rate. */
  fiatPaid?: FiatMoney;
}
/**
 * `debit` fixes what leaves the Consumer; `credit` fixes what the recipient
 * gets, which is how a naira bank send is usually asked for.
 */
export type FiatQuoteSide = 'debit' | 'credit';
export interface FiatProvider {
  readonly name: string;
  routes(): Promise<FiatRoute[]>;
  quote(
    route: FiatRoute,
    amountMinor: string,
    side?: FiatQuoteSide,
    /** Only passed to routes with `receiveAnyToken`, already checked against the Swap list. */
    receive?: FiatReceiveToken,
  ): Promise<ProviderFiatQuote>;
  createOrder(input: {
    idempotencyKey: string;
    route: FiatRoute;
    quote: ProviderFiatQuote;
    fields: Record<string, string>;
    /** Server-resolved Squads vault, never a caller-supplied destination. */
    destinationAddress: string;
    /** The id the provider verified the Consumer under, sent only once verified. */
    externalUserId?: string;
    webhookUrl?: string;
  }): Promise<ProviderFiatOrder>;
  /** Null when the provider has no record of the reference. */
  getOrder(reference: string): Promise<ProviderFiatOrderStatus | null>;
}
