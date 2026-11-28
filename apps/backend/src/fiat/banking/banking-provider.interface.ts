/** Provider contracts for bank rails, separate from conversion and chain custody. */
export type BankOperationStatus =
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'refunded'
  | 'unknown';
export interface BankAccount {
  provider: string;
  reference: string;
  accountNumber: string;
  accountName: string;
  bankName: string;
  currency: 'NGN';
  custody: 'pooled' | 'individual';
  /** The provider's own id, for providers whose deposits name it instead of our reference. */
  providerAccountId?: string;
  providerCustomerId?: string;
}
export interface BankRecipient {
  bankCode: string;
  accountNumber: string;
  accountName: string;
}
export interface BankOperation {
  provider: string;
  reference: string;
  providerReference: string;
  status: BankOperationStatus;
  amountMinor: string;
  currency: 'NGN';
  /** Only an authenticated, matched requery may be reconciled. */
  evidence: 'fixture' | 'submitted' | 'verified';
}
export interface BankAccountProvider {
  readonly name: string;
  /**
   * True when repeating createAccount with the same accountReference returns
   * the account already opened, so an uncertain attempt can be sent again.
   */
  readonly idempotentCreate?: boolean;
  createAccount(input: {
    reference: string;
    accountReference: string;
    firstName: string;
    lastName: string;
    email: string;
    bvn?: string;
    /** YYYY-MM-DD */
    dateOfBirth?: string;
    phoneNumber?: string;
  }): Promise<BankAccount>;
}
/** Authenticated read by the stable reference assigned before account creation. */
export interface BankAccountReader {
  retrieveAccount(
    accountReference: string,
    requestReference: string,
  ): Promise<BankAccount>;
}
/** A customer-scoped balance observation, not an authorization to spend it. */
export interface BankBalanceReader {
  getBalance(
    accountIdentifier: string,
    reference: string,
  ): Promise<{ amountMinor: string; currency: 'NGN'; observedAt: string }>;
}
/** Authenticated provider lookup. Observation alone is not customer settlement. */
export interface BankTransactionObservation {
  transactionId: string;
  merchantId: string | null;
  type: string;
  status: string;
  amountMinor: string;
  feeMinor: string | null;
  createdAt: string;
  source: string;
  evidence: 'authenticated_sandbox';
}
export interface BankTransactionReader {
  getTransaction(transactionId: string): Promise<BankTransactionObservation>;
}
/** Read-only indicative valuation. This never authorizes an exchange or payout. */
export interface BankUsdValuationReader {
  quoteNgnUsd(amountMinor: string): Promise<{
    debitNgnMinor: string;
    creditUsdMinor: string;
    observedAt: string;
    expiresAt: string;
    environment: 'sandbox';
    evidence: 'fixture';
  }>;
}
export interface BankPayoutProvider {
  readonly name: string;
  banks(): Promise<{ code: string; name: string }[]>;
  resolveRecipient(
    bankCode: string,
    accountNumber: string,
  ): Promise<BankRecipient>;
  submitPayout(input: {
    reference: string;
    amountMinor: string;
    recipient: BankRecipient;
    narration: string;
  }): Promise<BankOperation>;
  getPayout(input: {
    reference: string;
    providerReference: string;
    amountMinor: string;
    recipient: BankRecipient;
  }): Promise<BankOperation>;
}
