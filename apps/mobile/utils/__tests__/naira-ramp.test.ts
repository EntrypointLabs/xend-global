import {
  BANK_FUNDING_MARGIN_MS,
  bankOrderFundable,
  FiatOrderSchema,
  type FiatOrder,
  fiatErrorCode,
  fiatErrorMessage,
  minorToPlain,
  nairaAllowanceKnown,
  nairaAllowanceLeft,
  nairaLimitState,
} from "../fiat";

describe("naira ramp helpers", () => {
  it("prints exact USDC for a transfer, without trailing zeros", () => {
    expect(minorToPlain("30100000", 6)).toBe("30.1");
    expect(minorToPlain("1", 6)).toBe("0.000001");
    expect(minorToPlain("5000000", 2)).toBe("50000");
  });

  it("never reports a negative allowance", () => {
    const limits = { verified: false, windowHours: 24, limitMinor: "5000000" };
    const used = { receive: "1200000", send: "9000000" };
    expect(nairaAllowanceLeft({ ...limits, used }, "receive")).toBe(3_800_000n);
    expect(nairaAllowanceLeft({ ...limits, used }, "send")).toBe(0n);
  });

  it("leaves the send allowance whole after a full day of adding", () => {
    const limits = {
      verified: false,
      windowHours: 24,
      limitMinor: "5000000",
      used: { receive: "5000000", send: "0" },
    };
    expect(nairaAllowanceLeft(limits, "receive")).toBe(0n);
    expect(nairaAllowanceLeft(limits, "send")).toBe(5_000_000n);
  });

  it("tells within, verify and past the verified cap apart", () => {
    const unverified = {
      verified: false,
      windowHours: 24,
      limitMinor: "5000000",
      unverifiedLimitMinor: "5000000",
      verifiedLimitMinor: "500000000",
      used: { receive: "1000000", send: "0" },
    };
    expect(nairaLimitState(unverified, "receive", 4_000_000n)).toBe("ok");
    expect(nairaLimitState(unverified, "receive", 4_000_001n)).toBe("verify");
    expect(nairaLimitState(unverified, "receive", 499_000_000n)).toBe("verify");
    expect(nairaLimitState(unverified, "receive", 499_000_001n)).toBe(
      "reached"
    );

    const verified = {
      ...unverified,
      verified: true,
      limitMinor: "500000000",
    };
    expect(nairaLimitState(verified, "receive", 499_000_000n)).toBe("ok");
    expect(nairaLimitState(verified, "receive", 499_000_001n)).toBe("reached");
  });

  it("leaves a verified Consumer's limit to an older server that sends no verified cap", () => {
    const limits = {
      verified: true,
      windowHours: 24,
      limitMinor: "5000000",
      used: { receive: "0", send: "0" },
    };
    expect(nairaLimitState(limits, "receive", 6_000_000n)).toBe("ok");
    expect(nairaAllowanceKnown(limits, "receive")).toBeNull();
  });

  it("asks to verify when an older server gives no verified cap", () => {
    const limits = {
      verified: false,
      windowHours: 24,
      limitMinor: "5000000",
      used: { receive: "0", send: "0" },
    };
    expect(nairaLimitState(limits, "send", 900_000_000n)).toBe("verify");
  });

  it("reads typed refusals and only trusts messages that came with a code", () => {
    const refused = {
      data: { code: "VERIFICATION_REQUIRED", message: "Verify" },
    };
    expect(fiatErrorCode(refused)).toBe("VERIFICATION_REQUIRED");
    expect(fiatErrorMessage(refused)).toBe("Verify");
    expect(fiatErrorCode(new Error("socket hang up"))).toBeNull();
    expect(fiatErrorMessage(new Error("socket hang up"))).toBeNull();
  });

  it("parses a payout order's deposit instructions", () => {
    const money = (currency: "NGN" | "USDC", amountMinor: string) => ({
      currency,
      amountMinor,
      decimals: currency === "NGN" ? 2 : 6,
    });
    const route = {
      id: "paj:usdc-ngn",
      provider: "paj",
      direction: "send",
      environment: "production",
      sourceCurrency: "USDC",
      destinationCurrency: "NGN",
      network: "solana",
      quoteAvailable: true,
      orderAvailable: true,
      accountKinds: [],
      holdsFiat: false,
      thirdPartyPayments: "supported",
    };
    const order = FiatOrderSchema.parse({
      id: "o1",
      route,
      quote: {
        id: "q1",
        route,
        reference: "r",
        expiresAt: new Date().toISOString(),
        debit: money("USDC", "30000000"),
        credit: money("NGN", "4500000"),
        fees: [],
        fields: [],
        paymentStep: "account_transfer",
        verification: {
          limitMinor: "5000000",
          usedMinor: "0",
          verificationRequired: false,
        },
      },
      status: "awaiting_payment",
      instructions: {
        kind: "crypto_transfer",
        message: "Send",
        depositAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        depositAmount: money("USDC", "30100000"),
        payoutAccountName: "ADA OBI",
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      simulation: false,
    });
    expect(order.instructions.depositAmount?.amountMinor).toBe("30100000");
  });
});

describe("bankOrderFundable", () => {
  const now = Date.parse("2026-12-02T12:00:00.000Z");
  const order = (expiresAt?: string) =>
    ({
      instructions: { kind: "crypto_transfer", message: "", expiresAt },
    }) as FiatOrder;

  it("pays an order well inside its window", () => {
    expect(bankOrderFundable(order("2026-12-02T12:15:00.000Z"), now)).toBe(
      true
    );
  });

  it("refuses an order that expired or is about to", () => {
    expect(bankOrderFundable(order("2026-12-02T11:59:00.000Z"), now)).toBe(
      false
    );
    const edge = new Date(now + BANK_FUNDING_MARGIN_MS).toISOString();
    expect(bankOrderFundable(order(edge), now)).toBe(false);
  });

  it("refuses an order with no deadline", () => {
    expect(bankOrderFundable(order(undefined), now)).toBe(false);
    expect(bankOrderFundable(order("soon"), now)).toBe(false);
  });
});
