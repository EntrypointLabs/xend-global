import { Inject, Injectable, Logger } from '@nestjs/common';
import { SWAP_PROVIDER } from '../swap/swap.interface';
import type { SwapProvider } from '../swap/swap.interface';
import {
  SWAP_TOKEN_CATEGORIES,
  SWAP_TOKEN_DIRECTORY,
} from '../swap/swap-tokens.interface';
import type {
  SwapToken,
  SwapTokenDirectory,
} from '../swap/swap-tokens.interface';
import type { FiatReceiveToken } from './fiat-provider.interface';
import { FiatError } from './fiat.errors';

/** Naira ramps settle on Solana mainnet, where the Swap list also lives. */
export const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ESTIMATE_SLIPPAGE_BPS = 50;

/**
 * The tokens naira can buy: the verified ones Swap offers. A ticker is not an
 * identity, so a mint is only accepted when the list itself carries it.
 */
@Injectable()
export class FiatReceiveTokens {
  private readonly logger = new Logger(FiatReceiveTokens.name);

  constructor(
    @Inject(SWAP_TOKEN_DIRECTORY)
    private readonly directory: SwapTokenDirectory,
    @Inject(SWAP_PROVIDER) private readonly swaps: SwapProvider,
  ) {}

  async resolve(mint: string): Promise<FiatReceiveToken> {
    const refused = new FiatError(
      'RECEIVE_TOKEN_UNSUPPORTED',
      "You can't buy this token with naira. Pick one from Swap.",
    );
    if (!MINT.test(mint)) throw refused;
    let token: SwapToken | undefined;
    try {
      const shelves = await Promise.all(
        SWAP_TOKEN_CATEGORIES.map((category) =>
          this.directory.popular(category),
        ),
      );
      token = shelves.flat().find((t) => t.mint === mint);
      token ??= (await this.directory.search(mint)).find(
        (t) => t.mint === mint,
      );
    } catch (error) {
      this.logger.warn(
        `fiat.receive_tokens unavailable ${error instanceof Error ? error.message : ''}`,
      );
      throw new FiatError(
        'RECEIVE_TOKEN_UNAVAILABLE',
        "We can't check this token right now. Try again.",
        503,
      );
    }
    if (!token || token.trust !== 'verified') throw refused;
    return { mint: token.mint, symbol: token.symbol, decimals: token.decimals };
  }

  /** What `usdcMinor` buys of the token at today's best route. Display only. */
  async estimate(usdcMinor: bigint, token: FiatReceiveToken): Promise<bigint> {
    try {
      const price = await this.swaps.quote({
        inputMint: SOLANA_USDC_MINT,
        outputMint: token.mint,
        amountInRaw: usdcMinor.toString(),
        slippageBps: ESTIMATE_SLIPPAGE_BPS,
      });
      const out = BigInt(price.amountOutRaw);
      if (out > 0n) return out;
    } catch (error) {
      this.logger.warn(
        `fiat.receive_tokens no price mint=${token.mint} ${error instanceof Error ? error.message : ''}`,
      );
    }
    throw new FiatError(
      'NO_PRICE',
      `We can't price ${token.symbol} right now. Try another token.`,
    );
  }
}
