import { z } from "zod";

const currency = z.enum(["NGN", "USDC"]);
export const FiatRouteSchema = z.object({
  id: z.string(),
  provider: z.string(),
  direction: z.enum(["receive", "send"]),
  environment: z.enum(["simulation", "sandbox", "production"]),
  sourceCurrency: currency,
  destinationCurrency: currency,
  network: z.literal("solana"),
  quoteAvailable: z.boolean(),
  orderAvailable: z.boolean(),
  accountKinds: z.array(z.enum(["temporary", "permanent"])),
  holdsFiat: z.boolean(),
  thirdPartyPayments: z.enum(["supported", "unsupported", "unknown"]),
  /** The route can deliver any Swap token instead of USDC. */
  receiveAnyToken: z.boolean().optional(),
});
const money = z.object({
  currency,
  amountMinor: z.string().regex(/^\d+$/),
  decimals: z.union([z.literal(2), z.literal(6)]),
});
/** A Swap token a deposit buys instead of USDC; `currency` is its symbol. */
const tokenMoney = z.object({
  currency: z.string().min(1),
  amountMinor: z.string().regex(/^\d+$/),
  decimals: z.number().int().min(0),
  mint: z.string(),
  /** The partner converts on delivery, so what arrives can differ slightly. */
  estimated: z.literal(true),
});
const field = z.discriminatedUnion("type", [
  z.object({
    key: z.string(),
    label: z.string(),
    required: z.boolean(),
    type: z.literal("text"),
  }),
  z.object({
    key: z.string(),
    label: z.string(),
    required: z.boolean(),
    type: z.literal("select"),
    options: z.array(z.object({ value: z.string(), label: z.string() })).min(1),
  }),
]);
const LimitCheckSchema = z.object({
  limitMinor: z.string().regex(/^\d+$/),
  usedMinor: z.string().regex(/^\d+$/),
  verificationRequired: z.boolean(),
  /** Past even the verified cap: verifying would not help. */
  limitReached: z.boolean().default(false),
});
export const FiatQuoteSchema = z.object({
  id: z.string(),
  route: FiatRouteSchema,
  reference: z.string(),
  expiresAt: z.string().datetime(),
  debit: money,
  credit: z.union([tokenMoney, money]),
  /** What the order is priced in, when the credit is another token. */
  usdcEquivalent: money.optional(),
  fees: z.array(money),
  fields: z.array(field),
  paymentStep: z.enum([
    "manual_transfer",
    "account_transfer",
    "redirect",
    "simulation",
  ]),
  verification: LimitCheckSchema.optional(),
});
export const FiatOrderSchema = z.object({
  id: z.string(),
  route: FiatRouteSchema,
  quote: FiatQuoteSchema,
  status: z.enum([
    "creating",
    "awaiting_payment",
    "processing",
    "completed",
    "expired",
    "failed",
    "needs_attention",
    "return_pending",
    "returned",
  ]),
  instructions: z.object({
    kind: z.enum([
      "simulation",
      "bank_transfer",
      "crypto_transfer",
      "redirect",
    ]),
    message: z.string(),
    accountNumber: z.string().optional(),
    bankName: z.string().optional(),
    accountName: z.string().optional(),
    transferAmount: money.optional(),
    depositAddress: z.string().optional(),
    depositAmount: money.optional(),
    payoutAccountName: z.string().optional(),
    expiresAt: z.string().optional(),
    url: z.string().optional(),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
  simulation: z.boolean(),
});
export const FiatLimitsSchema = z.object({
  verified: z.boolean(),
  /** The cap that applies now. */
  limitMinor: z.string().regex(/^\d+$/),
  /** Both caps, so a screen can say what verifying unlocks. Older servers omit them. */
  unverifiedLimitMinor: z.string().regex(/^\d+$/).optional(),
  verifiedLimitMinor: z.string().regex(/^\d+$/).optional(),
  used: z.object({
    receive: z.string().regex(/^\d+$/),
    send: z.string().regex(/^\d+$/),
  }),
  windowHours: z.number(),
});
export const VerificationSchema = z.object({
  status: z.enum([
    "unverified",
    "code_sent",
    "in_review",
    "verified",
    "declined",
  ]),
  declineCode: z.string().optional(),
  codeExpiresAt: z.string().optional(),
});
export const VerificationConsentSchema = z.object({
  version: z.string(),
  text: z.string(),
});
export const PayoutBankSchema = z.object({
  code: z.string(),
  name: z.string(),
  logoKey: z.string().nullable().optional(),
});
export type FiatLimits = z.infer<typeof FiatLimitsSchema>;
export type Verification = z.infer<typeof VerificationSchema>;
export type PayoutBank = z.infer<typeof PayoutBankSchema>;
export type FiatMoney = z.infer<typeof money>;
export type TokenMoney = z.infer<typeof tokenMoney>;
export type FiatRoute = z.infer<typeof FiatRouteSchema>;
export type FiatQuote = z.infer<typeof FiatQuoteSchema>;
export type FiatOrder = z.infer<typeof FiatOrderSchema>;
export type FiatSimulationEvent =
  | "payment_received"
  | "complete"
  | "fail"
  | "return"
  | "expire";

/** Never round money through a JS floating-point number. */
export function fiatAmountMinor(input: string, decimals: 2 | 6): string | null {
  if (!/^\d+(\.\d+)?$/.test(input) || input.length > 30) return null;
  const [whole, fraction = ""] = input.split(".");
  if (fraction.length > decimals) return null;
  const minor =
    (whole + fraction.padEnd(decimals, "0")).replace(/^0+/, "") || "0";
  return minor === "0" ? null : minor;
}
/**
 * Naira left before verification is needed: the allowance minus the last 24h
 * in that direction. Adding and sending are counted apart.
 */
export function nairaAllowanceLeft(
  limits: FiatLimits,
  direction: FiatRoute["direction"]
): bigint {
  const left = BigInt(limits.limitMinor) - BigInt(limits.used[direction]);
  return left > 0n ? left : 0n;
}
/**
 * A server from before the verified cap sends only the unverified allowance,
 * which says nothing about a verified Consumer: leave their limit to it.
 */
export function verifiedCapUnknown(limits: FiatLimits): boolean {
  return limits.verified && !limits.verifiedLimitMinor;
}

/** What is left today, or null when the server gave no cap for this Consumer. */
export function nairaAllowanceKnown(
  limits: FiatLimits,
  direction: FiatRoute["direction"]
): bigint | null {
  return verifiedCapUnknown(limits)
    ? null
    : nairaAllowanceLeft(limits, direction);
}

export type NairaLimitState = "ok" | "verify" | "reached";

/**
 * Where an amount sits against the limits: within them, over the unverified
 * cap but within what verifying unlocks, or past what anyone can move today.
 */
export function nairaLimitState(
  limits: FiatLimits,
  direction: FiatRoute["direction"],
  amountMinor: bigint
): NairaLimitState {
  if (verifiedCapUnknown(limits)) return "ok";
  if (amountMinor <= nairaAllowanceLeft(limits, direction)) return "ok";
  if (limits.verified) return "reached";
  if (!limits.verifiedLimitMinor) return "verify";
  const afterVerifying =
    BigInt(limits.verifiedLimitMinor) - BigInt(limits.used[direction]);
  return amountMinor <= afterVerifying ? "verify" : "reached";
}

/**
 * Signing and landing the transfer takes time, so a bank order this close to
 * its deadline counts as closed: once the window passes, the partner may hand
 * the unfunded deposit address to someone else's order.
 */
export const BANK_FUNDING_MARGIN_MS = 2 * 60_000;

/** False when the order has no deadline, so an unknown window is never paid. */
export function bankOrderFundable(order: FiatOrder, now = Date.now()): boolean {
  const deadline = Date.parse(order.instructions.expiresAt ?? "");
  return Number.isFinite(deadline) && now < deadline - BANK_FUNDING_MARGIN_MS;
}

/** Minor units as a plain decimal string, for sendCrypto and display. */
export function minorToPlain(amountMinor: string, decimals: number): string {
  const digits = amountMinor.padStart(decimals + 1, "0");
  const whole = digits.slice(0, -decimals).replace(/^0+(?=\d)/, "");
  const fraction = digits.slice(-decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}
export function fiatMoneyLabel(value: z.infer<typeof money>): string {
  const digits = value.amountMinor.padStart(value.decimals + 1, "0");
  return `${digits.slice(0, -value.decimals)}.${digits.slice(-value.decimals)} ${value.currency}`;
}
export function fiatFieldsValid(
  quote: FiatQuote,
  values: Record<string, string>
): boolean {
  return quote.fields.every((f) => {
    const value = values[f.key]?.trim() || "";
    return (
      (!f.required && !value) ||
      (Boolean(value) &&
        (f.type !== "select" || f.options.some((o) => o.value === value)))
    );
  });
}

type CodedError = { data?: { code?: unknown; message?: unknown } };

/** The backend's typed refusal code, from the API or the demo backend. */
export function fiatErrorCode(err: unknown): string | null {
  const code = (err as CodedError | null)?.data?.code;
  return typeof code === "string" ? code : null;
}

/** A sentence safe to show: the backend's own, or the demo's. */
export function fiatErrorMessage(err: unknown): string | null {
  const message = (err as CodedError | null)?.data?.message;
  if (typeof message === "string") return message;
  if (fiatErrorCode(err) && err instanceof Error) return err.message;
  return null;
}
