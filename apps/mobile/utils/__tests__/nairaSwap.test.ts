import {
  NAIRA_TOKEN,
  nairaForUsdc,
  nairaSwapMode,
  payoutRetryAmount,
  usdcForNaira,
} from "@/utils/nairaSwap";

const sol = {
  mint: "So11111111111111111111111111111111111111112",
  symbol: "SOL",
  name: "Solana",
  decimals: 9,
  iconUrl: null,
};

describe("nairaSwapMode", () => {
  it("is a purchase when naira is paid", () => {
    expect(nairaSwapMode({ pay: NAIRA_TOKEN, receive: sol })).toBe("buy");
  });
  it("is a sale when naira is received", () => {
    expect(nairaSwapMode({ pay: sol, receive: NAIRA_TOKEN })).toBe("sell");
  });
  it("is an ordinary swap without naira", () => {
    expect(nairaSwapMode({ pay: sol, receive: sol })).toBeNull();
  });
});

describe("rate conversion", () => {
  it("never draws more USDC than the naira typed is worth", () => {
    expect(usdcForNaira(1500, 1500)).toBe("1000000");
    expect(usdcForNaira(1000, 1500)).toBe("666666");
  });
  it("prices nothing without a rate", () => {
    expect(usdcForNaira(1000, 0)).toBe("0");
    expect(nairaForUsdc("1000000", 0)).toBe(0);
  });
  it("rounds naira down", () => {
    expect(nairaForUsdc("1999999", 1500)).toBe(2999);
  });
});

describe("payoutRetryAmount", () => {
  it("asks for nothing more when the deposit already fits", () => {
    expect(payoutRetryAmount(100n, 100n)).toBeNull();
    expect(payoutRetryAmount(100n, 90n)).toBeNull();
  });
  it("takes the partner's fee off a second order", () => {
    expect(payoutRetryAmount(100_000_000n, 100_400_000n)).toBe(99_600_000n);
  });
  it("gives up when the fee is as large as the sale", () => {
    expect(payoutRetryAmount(100n, 200n)).toBeNull();
  });
});
