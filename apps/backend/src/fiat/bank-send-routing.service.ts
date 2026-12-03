import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FiatError } from './fiat.errors';
import type { PayoutBank } from './providers/bank-logos';
import { PajPayoutBanksService } from './providers/paj-payout-banks.service';
import { PaycrestPayoutBanksService } from './providers/paycrest/paycrest-payout-banks.service';

export const PAJ_SEND_ROUTE = 'paj:usdc-ngn';
export const PAYCREST_SEND_ROUTE = 'paycrest:usdc-ngn';

interface PayoutBanks {
  list(): Promise<{ banks: PayoutBank[] }>;
  candidates(accountNumber: string): Promise<{ banks: PayoutBank[] }>;
  lookup(
    bankCode: string,
    accountNumber: string,
  ): Promise<{ accountName: string | null }>;
}

/**
 * Which partner pays out a Consumer's bank sends. PAJ is open only to the
 * accounts in FIAT_PAJ_PAYOUT_TESTERS (`*` opens it to everyone); the rest
 * stay on Paycrest. The bank list and name lookup follow the same partner,
 * because each one accepts only its own bank codes.
 */
@Injectable()
export class BankSendRouting {
  constructor(
    private readonly config: ConfigService,
    private readonly paj: PajPayoutBanksService,
    private readonly paycrest: PaycrestPayoutBanksService,
  ) {}

  usesPaj(userId: string): boolean {
    const testers = (this.config.get<string>('FIAT_PAJ_PAYOUT_TESTERS') ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    return testers.includes('*') || testers.includes(userId);
  }

  route(userId: string): { routeId: string } {
    return {
      routeId: this.usesPaj(userId) ? PAJ_SEND_ROUTE : PAYCREST_SEND_ROUTE,
    };
  }

  banks(userId: string): PayoutBanks {
    return this.usesPaj(userId) ? this.paj : this.paycrest;
  }

  /** Quotes are the way into an order, so the gate sits here. */
  assertRouteOpen(userId: string, routeId: string): void {
    if (routeId === PAJ_SEND_ROUTE && !this.usesPaj(userId)) {
      throw new FiatError(
        'ROUTE_UNAVAILABLE',
        'This transfer route is unavailable.',
        503,
      );
    }
  }
}
