/**
 * Typed errors thrown by ReferralService and mapped to HTTP codes by
 * ReferralController. Each message is fixed and reaches the Consumer as
 * written.
 */

/** No Account holds the code that was entered. */
export class ReferralCodeNotFoundError extends Error {
  readonly code = 'REFERRAL_CODE_NOT_FOUND';
  constructor() {
    super("That code doesn't match anyone on Prydd. Check it and try again.");
    this.name = 'ReferralCodeNotFoundError';
  }
}

/** The Consumer entered their own code. */
export class ReferralSelfError extends Error {
  readonly code = 'REFERRAL_SELF';
  constructor() {
    super("That's your own code. Share it with a friend instead.");
    this.name = 'ReferralSelfError';
  }
}

/** Someone else already referred this Consumer. */
export class ReferralAlreadyClaimedError extends Error {
  readonly code = 'REFERRAL_ALREADY_CLAIMED';
  constructor() {
    super('You already joined with a referral code.');
    this.name = 'ReferralAlreadyClaimedError';
  }
}

/** The Account is too old to say who brought it. */
export class ReferralWindowClosedError extends Error {
  readonly code = 'REFERRAL_WINDOW_CLOSED';
  constructor() {
    super('Referral codes can only be added in your first days on Prydd.');
    this.name = 'ReferralWindowClosedError';
  }
}
