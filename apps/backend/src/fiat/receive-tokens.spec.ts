import { NoSwapRouteError } from '../swap/swap.errors';
import type { SwapProvider } from '../swap/swap.interface';
import type {
  SwapToken,
  SwapTokenDirectory,
} from '../swap/swap-tokens.interface';
import { FiatReceiveTokens, SOLANA_USDC_MINT } from './receive-tokens';

const errorCode = (code: string): unknown => {
  const response: unknown = expect.objectContaining({ code });
  return expect.objectContaining({ response });
};

const token = (overrides: Partial<SwapToken>): SwapToken => ({
  mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  symbol: 'USDT',
  name: 'Tether',
  decimals: 6,
  iconUrl: null,
  category: 'crypto',
  trust: 'verified',
  usdPrice: 1,
  ...overrides,
});

describe('FiatReceiveTokens', () => {
  const USDT = token({});
  const BONK = token({
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    symbol: 'Bonk',
    decimals: 5,
    category: 'meme',
  });
  const COPY = token({
    mint: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
    trust: 'caution',
  });
  let popular: jest.Mock<Promise<SwapToken[]>, [string?]>;
  let search: jest.Mock<Promise<SwapToken[]>, [string]>;
  let swaps: { quote: jest.Mock };
  let tokens: FiatReceiveTokens;

  beforeEach(() => {
    popular = jest.fn((category?: string) =>
      Promise.resolve(
        category === 'meme' ? [BONK] : category === 'crypto' ? [USDT] : [],
      ),
    );
    search = jest.fn<Promise<SwapToken[]>, [string]>(() => Promise.resolve([]));
    swaps = { quote: jest.fn() };
    tokens = new FiatReceiveTokens(
      { popular, search } as unknown as SwapTokenDirectory,
      swaps as unknown as SwapProvider,
    );
  });

  it('accepts a verified token from any Swap shelf', async () => {
    await expect(tokens.resolve(BONK.mint)).resolves.toEqual({
      mint: BONK.mint,
      symbol: 'Bonk',
      decimals: 5,
    });
    expect(search).not.toHaveBeenCalled();
  });

  it('finds a verified token Swap reaches by search', async () => {
    const JUP = token({
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      symbol: 'JUP',
    });
    search.mockResolvedValue([JUP]);
    await expect(tokens.resolve(JUP.mint)).resolves.toMatchObject({
      symbol: 'JUP',
    });
  });

  it('refuses a mint Swap does not offer, and an unverified copy', async () => {
    await expect(
      tokens.resolve('11111111111111111111111111111111'),
    ).rejects.toEqual(errorCode('RECEIVE_TOKEN_UNSUPPORTED'));
    search.mockResolvedValue([COPY]);
    await expect(tokens.resolve(COPY.mint)).rejects.toEqual(
      errorCode('RECEIVE_TOKEN_UNSUPPORTED'),
    );
  });

  it('says so when the list cannot be read', async () => {
    search.mockRejectedValue(new Error('status 500'));
    await expect(
      tokens.resolve('11111111111111111111111111111111'),
    ).rejects.toEqual(errorCode('RECEIVE_TOKEN_UNAVAILABLE'));
  });

  it('prices USDC into the token through the swap quote', async () => {
    swaps.quote.mockResolvedValue({ amountOutRaw: '31240000' });
    await expect(tokens.estimate(31_250_000n, USDT)).resolves.toBe(31_240_000n);
    expect(swaps.quote).toHaveBeenCalledWith(
      expect.objectContaining({
        inputMint: SOLANA_USDC_MINT,
        outputMint: USDT.mint,
        amountInRaw: '31250000',
      }),
    );
  });

  it('has no price for a token with no route', async () => {
    swaps.quote.mockRejectedValue(new NoSwapRouteError('No route'));
    await expect(tokens.estimate(1_000_000n, USDT)).rejects.toEqual(
      errorCode('NO_PRICE'),
    );
  });
});
