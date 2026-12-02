import { Injectable, Logger } from '@nestjs/common';
import { FiatError } from '../fiat.errors';
import {
  PajClient,
  PajRequestError,
  type PajBank,
} from '../../settlement/providers/paj/paj.client';
import { candidateBankCodes } from '../banking/nuban';
import { bankLogoKey, PAYOUT_CODE_BY_NUBAN_CODE } from './bank-logos';

export type PayoutBank = PajBank & { logoKey: string | null };

const LIST_TTL_MS = 10 * 60_000;

/**
 * Banks a naira payout can reach, and the holder name behind an account
 * number. Codes are PAJ's own, so the code a Consumer picks here is the one
 * the payout order carries.
 */
@Injectable()
export class PayoutBanksService {
  private readonly logger = new Logger(PayoutBanksService.name);
  private cached: { at: number; banks: PayoutBank[] } | null = null;

  constructor(private readonly paj: PajClient) {}

  async list(): Promise<{ banks: PayoutBank[] }> {
    if (this.cached && Date.now() - this.cached.at < LIST_TTL_MS) {
      return { banks: this.cached.banks };
    }
    try {
      const banks = (await this.paj.getBanks())
        .map(({ code, name }) => ({ code, name: name.trim() }))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((bank) => ({ ...bank, logoKey: bankLogoKey(bank.code) }));
      this.cached = { at: Date.now(), banks };
      return { banks };
    } catch (error) {
      if (this.cached) return { banks: this.cached.banks };
      throw this.unavailable(error);
    }
  }

  /**
   * Banks this account number could belong to, most used first, from the
   * NUBAN check digit. A guess to save a search, never a check: the lookup
   * still decides.
   */
  async candidates(accountNumber: string): Promise<{ banks: PayoutBank[] }> {
    const { banks } = await this.list();
    const byCode = new Map(banks.map((bank) => [bank.code, bank]));
    return {
      banks: candidateBankCodes(accountNumber)
        .map((code) => byCode.get(PAYOUT_CODE_BY_NUBAN_CODE[code] ?? ''))
        .filter((bank): bank is PayoutBank => bank !== undefined),
    };
  }

  /**
   * PAJ has no bare name check: registering the account is how it asks the
   * bank. Registration is idempotent, so a repeated lookup is harmless.
   */
  async lookup(
    bankCode: string,
    accountNumber: string,
  ): Promise<{ accountName: string | null }> {
    try {
      const account = await this.paj.registerBankAccount({
        bankCode,
        accountNumber,
      });
      return { accountName: account.accountName };
    } catch (error) {
      if (
        error instanceof PajRequestError &&
        (error.status === 400 || error.status === 404)
      ) {
        throw new FiatError(
          'ACCOUNT_NOT_FOUND',
          'That account number was not found at this bank.',
        );
      }
      throw this.unavailable(error);
    }
  }

  private unavailable(error: unknown): FiatError {
    this.logger.warn(
      `paj payout banks unavailable ${error instanceof Error ? error.message : ''}`,
    );
    return new FiatError(
      'ROUTE_UNAVAILABLE',
      'Bank payouts are unavailable right now. Try again shortly.',
      503,
    );
  }
}
