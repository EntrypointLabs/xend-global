export type BankAccountRefusalReason =
  | 'identity_incomplete'
  | 'identity_mismatch'
  | 'details_in_use'
  | 'verification_unavailable'
  | 'unavailable'
  | 'provider_refused';

/**
 * The provider answered and opened nothing, so the same person may correct
 * their details and ask again. Anything less certain must not use this.
 */
export class BankAccountRefused extends Error {
  constructor(readonly reason: BankAccountRefusalReason) {
    super(`BANK_ACCOUNT_REFUSED:${reason}`);
    this.name = 'BankAccountRefused';
  }
}
