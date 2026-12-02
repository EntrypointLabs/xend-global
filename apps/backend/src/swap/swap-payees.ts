import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { FIAT_STORE, type FiatStore } from '../fiat/fiat.repository';

export const SWAP_PAYEES = Symbol('SWAP_PAYEES');

/** Who a swap may pay out of its proceeds, and exactly how much. */
export interface SwapPayee {
  to: string;
  mint: string;
  decimals: number;
  amountRaw: string;
}

export interface SwapPayees {
  /**
   * The deposit a Consumer's own payout order is waiting for, or null when
   * the order is not theirs, not a payout, or no longer waiting.
   */
  forOrder(userId: string, orderId: string): Promise<SwapPayee | null>;
}

/**
 * Payout orders are the only payees a swap may name. The address and amount
 * come from the order the partner opened, never from the request.
 */
@Injectable()
export class FiatOrderPayees implements SwapPayees {
  constructor(
    @Inject(FIAT_STORE) private readonly store: FiatStore,
    private readonly config: ConfigService,
  ) {}

  async forOrder(userId: string, orderId: string): Promise<SwapPayee | null> {
    const row = await this.store.order(userId, orderId);
    const order = row?.order;
    if (
      !order ||
      order.simulation ||
      order.route.direction !== 'send' ||
      order.status !== 'awaiting_payment'
    ) {
      return null;
    }
    const { kind, depositAddress, depositAmount, expiresAt } =
      order.instructions;
    if (
      kind !== 'crypto_transfer' ||
      !depositAddress ||
      depositAmount?.currency !== 'USDC' ||
      (expiresAt && Date.parse(expiresAt) <= Date.now())
    ) {
      return null;
    }
    return {
      to: depositAddress,
      mint: this.config.getOrThrow<string>('EXPO_PUBLIC_USDC_MINT_ADDRESS'),
      decimals: depositAmount.decimals,
      amountRaw: depositAmount.amountMinor,
    };
  }
}
