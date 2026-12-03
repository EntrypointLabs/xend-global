/**
 * Typed errors thrown by NamesService and mapped to HTTP codes by
 * NamesController. Each message is fixed and reaches the Consumer as written.
 */
import { NAME_REJECTION_MESSAGES, type NameRejection } from './name-rules';

export class NameInvalidError extends Error {
  readonly code = 'NAME_INVALID';
  constructor(readonly reason: NameRejection) {
    super(NAME_REJECTION_MESSAGES[reason]);
    this.name = 'NameInvalidError';
  }
}

/** Someone holds it, or released it recently enough that it is held back. */
export class NameTakenError extends Error {
  readonly code = 'NAME_TAKEN';
  constructor() {
    super('That name is taken. Try another.');
    this.name = 'NameTakenError';
  }
}

/** One name per Consumer; the current one has to go first. */
export class NameAlreadyHeldError extends Error {
  readonly code = 'NAME_ALREADY_HELD';
  constructor() {
    super('You already have a name. Remove it before choosing another.');
    this.name = 'NameAlreadyHeldError';
  }
}

/** Nothing to point the name at until the Account exists on-chain. */
export class NameNeedsAccountError extends Error {
  readonly code = 'NAME_NEEDS_ACCOUNT';
  constructor() {
    super('Finish setting up your Account before choosing a name.');
    this.name = 'NameNeedsAccountError';
  }
}

export class NameNotHeldError extends Error {
  readonly code = 'NAME_NOT_HELD';
  constructor() {
    super("You don't have a name to remove.");
    this.name = 'NameNotHeldError';
  }
}

/** Claims are switched off: no authority key is configured. */
export class NamesUnavailableError extends Error {
  readonly code = 'NAMES_UNAVAILABLE';
  constructor() {
    super("Names aren't available right now. Try again later.");
    this.name = 'NamesUnavailableError';
  }
}

/** The transaction failed or never confirmed. Nothing was claimed. */
export class NameChainError extends Error {
  readonly code = 'NAME_CHAIN_FAILED';
  constructor(readonly cause?: unknown) {
    super("Couldn't save your name. Try again.");
    this.name = 'NameChainError';
  }
}
