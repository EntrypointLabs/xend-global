import type {
  AccountEventRow,
  AwaitingPayment,
  TransferRow,
} from "@/utils/apiClient";
import { earnAssetByMint, JUPITER_EARN_ASSETS } from "@prydd/smart-account";
import { getUsdcMint } from "@/utils/cluster";
import { formatRawAmount, WRAPPED_SOL_MINT } from "@/utils/swap";
import type { MerchantCategory } from "@/utils/merchantCategory";
import { describeToken, formatTokenAmount } from "@/utils/tokens";
import { formatUsdFromString } from "@/utils/balances";
import {
  formatDollarsMinor,
  formatNaira,
  type RampDetails,
} from "@/utils/ramp";

/**
 * Canonical, presentation-ready shape for a single transfer as the Activity
 * feed renders it. Intentionally free of React/React Native imports so the
 * mapping/grouping logic is unit-testable under plain jest.
 */
export interface ActivityEntry {
  id: string;
  direction: "send" | "receive";
  status: "pending" | "confirmed" | "failed";
  // A plain send/receive, a settled merchant Payment, a non-money account
  // event, or a Payment still waiting on this phone. The first two are
  // lowercase matching the backend transfer_kind wire literal; "security" and
  // "awaiting" are client-side only, since CONTEXT.md defines Activity as
  // covering non-money events too.
  kind: "transfer" | "payment" | "security" | "awaiting";
  /**
   * One side of the Consumer's own swap. Still a transfer, with a direction
   * and an amount, but the other party is a trading venue: showing its
   * address as someone they paid would misdescribe what they did.
   */
  isSwap?: boolean;
  /**
   * Both sides of the swap and where it was routed, when the feed carries
   * them. The entry is then the whole trade, not one side of it.
   */
  swap?: SwapSummary;
  /**
   * The Earn deposit or withdrawal this entry stands for. The entry's amount
   * is then the lent token moved and the receipt token is never shown.
   */
  earn?: EarnMovement;
  /** Set only on `security` entries: what changed on the Account. */
  securityLabel?: string;
  /**
   * Set only on `security` entries: which key or name it was.
   *
   * Its own field rather than folded into the label, because the row shows the
   * two on separate lines and the detail sheet leads with this one.
   */
  securitySubject?: string;
  /**
   * Set only on `security` entries: which kind it is.
   *
   * Carried rather than inferred from the label. Reading the wording to pick
   * an icon breaks the moment the wording changes, and it already did: a
   * renamed wallet was being drawn with a key.
   */
  securityKind?: AccountEventRow["kind"];
  merchantName: string | null;
  /** Set only on `payment` entries. */
  merchantLogoUrl?: string | null;
  merchantCategory?: MerchantCategory | null;
  /**
   * Set only on `awaiting` entries: the Merchant's own currency and the figure
   * they quoted.
   *
   * Carried instead of the token amount because nothing has moved yet. There is
   * no settlement figure to render, and showing one would put a number on the
   * feed that no Payment has produced.
   */
  displayCurrency?: string;
  displayAmountMinor?: string;
  mint: string;
  amountRaw: string;
  decimals: number;
  self: string;
  counterparty: string;
  signature: string | null;
  /**
   * The token's logo, carried on the row rather than looked up from what the
   * Consumer holds now, so a sold-out token keeps its identity.
   */
  iconUrl?: string | null;
  /** What a Consumer calls the token: "Solana". */
  tokenName?: string | null;
  /** The ticker shown beside the amount. */
  tokenSymbol?: string | null;
  /**
   * What the transfer was worth in USD when it happened, as a decimal string.
   * Frozen at the time of the transfer, so it does not move with the market.
   */
  usdValue?: string | null;
  memo: string | null;
  /** The naira order behind this transfer, when it was a deposit or bank send. */
  ramp?: RampDetails | null;
  createdAt: string;
  confirmedAt: string | null;
}

export interface SwapSide {
  mint: string;
  amountRaw: string;
  /**
   * Null when nothing says how precise the mint is: a swap recorded before
   * decimals were kept, whose side was never indexed and is not held. The
   * amount is then left unshown rather than guessed.
   */
  decimals: number | null;
  name?: string | null;
  symbol?: string | null;
  iconUrl?: string | null;
}

export interface SwapSummary {
  pay: SwapSide;
  receive: SwapSide;
  /**
   * The received amount is on its way rather than unrecorded: this phone sent
   * the swap and has not read what came back yet.
   */
  receiving?: boolean;
  /** The venues the route ran through, in order, each named once. */
  venues: string[];
}

export type EarnMovement = NonNullable<TransferRow["earn"]>;

export const EARN_PROVIDER_NAMES: Record<EarnMovement["provider"], string> = {
  kamino: "Kamino",
  jupiter: "Jupiter Lend",
};

export interface ActivitySection {
  title: string;
  data: ActivityEntry[];
}

/** A completed Spend happened at chain confirmation, not at later indexing. */
export function activityDetailTimestamp(
  entry: Pick<ActivityEntry, "status" | "createdAt" | "confirmedAt">
): string {
  return entry.status === "confirmed"
    ? (entry.confirmedAt ?? entry.createdAt)
    : entry.createdAt;
}

export interface MapTransferContext {
  selfAddress: string;
  decimalsByMint: Record<string, number>;
  /**
   * Logos by mint from the balance read.
   *
   * A fallback only: rows carry their own logo now, because this map knows
   * nothing about a token the Consumer has sold.
   */
  iconsByMint?: Record<string, string>;
}

const DEFAULT_DECIMALS = 6;

/**
 * Adapt a raw backend `TransferRow` into the canonical `ActivityEntry`.
 * The counterparty is the "other side" relative to the signed-in wallet:
 * the recipient for a SEND, the sender for a RECEIVE.
 */
export function mapTransferRowToActivityEntry(
  row: TransferRow,
  ctx: MapTransferContext
): ActivityEntry {
  const direction = row.direction === "SEND" ? "send" : "receive";
  const counterparty =
    row.direction === "SEND" ? row.toAddress : row.fromAddress;

  return {
    id: row.id,
    direction,
    status: row.status.toLowerCase() as ActivityEntry["status"],
    kind: row.kind === "payment" ? "payment" : "transfer",
    isSwap: row.swap === true,
    merchantName: row.merchantName,
    merchantLogoUrl:
      row.kind === "payment" ? (row.merchantLogoUrl ?? null) : null,
    merchantCategory:
      row.kind === "payment" ? (row.merchantCategory ?? null) : null,
    mint: row.mint,
    amountRaw: row.amountRaw,
    // The row's own decimals first. The holdings lookup only knows mints the
    // Consumer still holds, so relying on it renders the history of anything
    // they have since sent away out by orders of magnitude.
    decimals: row.decimals ?? ctx.decimalsByMint[row.mint] ?? DEFAULT_DECIMALS,
    iconUrl: row.tokenIconUrl ?? ctx.iconsByMint?.[row.mint] ?? null,
    tokenName: row.tokenName ?? null,
    tokenSymbol: row.tokenSymbol ?? null,
    usdValue: row.usdValue ?? null,
    self: ctx.selfAddress,
    counterparty,
    signature: row.signature,
    memo: row.memo,
    ramp: row.ramp ?? null,
    createdAt: row.createdAt,
    confirmedAt: row.confirmedAt,
  };
}

/** Mints whose precision is fixed, for swaps that did not record theirs. */
const KNOWN_DECIMALS: Record<string, number> = { [WRAPPED_SOL_MINT]: 9 };
const USDC_DECIMALS = 6;

/**
 * Transfer rows as Activity entries, with each swap as one entry.
 *
 * The chain reports a swap as separate movements, and not reliably: the paid
 * side can arrive twice and the received side not at all. Shown as they come,
 * one trade reads as several unrelated payments.
 */
export function mapTransferRowsToActivityEntries(
  rows: TransferRow[],
  ctx: MapTransferContext
): ActivityEntry[] {
  const entries: ActivityEntry[] = [];
  const swaps = new Map<string, TransferRow[]>();
  const earns = new Map<string, TransferRow[]>();

  for (const row of rows) {
    if (isSwapRentRefund(row)) continue;
    if (row.earn && row.signature) {
      const legs = earns.get(row.signature);
      if (legs) legs.push(row);
      else earns.set(row.signature, [row]);
      continue;
    }
    if (!row.swapDetails || !row.signature) {
      entries.push(mapTransferRowToActivityEntry(row, ctx));
      continue;
    }
    const legs = swaps.get(row.signature);
    if (legs) legs.push(row);
    else swaps.set(row.signature, [row]);
  }

  for (const legs of swaps.values()) {
    const details = legs[0].swapDetails!;
    const side = (
      quoted: typeof details.pay,
      direction: TransferRow["direction"]
    ): SwapSide => {
      const moved = legs.filter(
        (leg) => leg.direction === direction && leg.mint === quoted.mint
      );
      // What moved, when the chain reported it exactly once. Otherwise the
      // quoted figure, which is within the slippage the Consumer accepted.
      const leg = moved.length === 1 ? moved[0] : undefined;
      return {
        mint: quoted.mint,
        amountRaw: leg?.amountRaw ?? quoted.amountRaw,
        decimals:
          quoted.decimals ??
          moved[0]?.decimals ??
          ctx.decimalsByMint[quoted.mint] ??
          KNOWN_DECIMALS[quoted.mint] ??
          (quoted.mint === getUsdcMint() ? USDC_DECIMALS : null),
        name: quoted.tokenName ?? moved[0]?.tokenName ?? null,
        symbol: quoted.tokenSymbol ?? moved[0]?.tokenSymbol ?? null,
        iconUrl:
          quoted.tokenIconUrl ??
          moved[0]?.tokenIconUrl ??
          ctx.iconsByMint?.[quoted.mint] ??
          null,
      };
    };
    // A sale paid straight out to a bank is that bank send, so its payout leg
    // stands for the trade and keeps the naira order, the USDC deposit leg
    // first. Otherwise the paid side does: it is the row the chain always
    // reports, and its time is when the Consumer acted.
    const base =
      legs.find((leg) => leg.ramp && leg.mint === getUsdcMint()) ??
      legs.find((leg) => leg.ramp) ??
      legs.find((leg) => leg.direction === "SEND") ??
      legs[0];
    const swap: SwapSummary = {
      pay: side(details.pay, "SEND"),
      receive: side(details.receive, "RECEIVE"),
      venues: [...new Set(details.venues)],
    };
    const entry: ActivityEntry = {
      ...mapTransferRowToActivityEntry(base, ctx),
      // The payout went to the bank's partner, not a trading venue.
      ...(base.ramp ? { isSwap: false } : {}),
      swap,
    };
    if (base.ramp && base.mint !== getUsdcMint()) {
      // The payout is known before its USDC deposit leg is indexed; until
      // then the quoted USDC out stands in for it.
      entry.mint = swap.receive.mint;
      entry.amountRaw = swap.receive.amountRaw;
      entry.decimals = swap.receive.decimals ?? USDC_DECIMALS;
      entry.direction = "send";
    }
    entries.push(entry);
  }

  for (const legs of earns.values()) entries.push(earnEntry(legs, ctx));

  return entries;
}

/**
 * One Earn deposit or withdrawal from whichever of its legs were indexed.
 *
 * On chain it is a lent-asset leg and a receipt-token leg, which read as a payment
 * to a vault and a deposit of some unfamiliar token. Either can be missing, so
 * the amount comes from the operation, not from a leg.
 */
function earnEntry(
  legs: TransferRow[],
  ctx: MapTransferContext
): ActivityEntry {
  const earn = legs[0].earn!;
  const direction = earn.action === "deposit" ? "SEND" : "RECEIVE";
  const usdc = getUsdcMint();
  const asset = earn.mint ? earnAssetByMint(earn.mint) : null;
  const mint = asset ? earn.mint! : usdc;
  const base =
    legs.find((leg) => leg.mint === mint && leg.direction === direction) ??
    legs[0];
  return {
    ...mapTransferRowToActivityEntry(base, ctx),
    direction: earn.action === "deposit" ? "send" : "receive",
    mint,
    amountRaw: earn.amountRaw,
    decimals: asset ? JUPITER_EARN_ASSETS[asset].decimals : USDC_DECIMALS,
    iconUrl: null,
    tokenName: null,
    tokenSymbol: asset ?? "USDC",
    // Money moved between the Consumer's own holdings, so it is neither spent
    // nor received.
    usdValue: null,
    counterparty: "",
    earn: { ...earn },
  };
}

/** "Deposit" or "Withdrawal". */
export function earnActionLabel(earn: EarnMovement): string {
  return earn.action === "deposit" ? "Deposit" : "Withdrawal";
}

/** "$15.04" for USDC, "0.1491 SOL" for any other lent token. */
export function earnAmountLabel(entry: ActivityEntry): string {
  const symbol = entry.tokenSymbol ?? "USDC";
  if (symbol === "USDC")
    return formatDollarsMinor(entry.amountRaw, entry.decimals);
  const amount = formatTokenAmount(
    Number(entry.amountRaw) / 10 ** entry.decimals,
    entry.decimals
  );
  return `${amount} ${symbol}`;
}

/**
 * What a non-USDC Earn move was worth when it confirmed, shown beneath the
 * token amount. Null for USDC, which already reads in dollars, and while the
 * move is unconfirmed or unpriced.
 */
export function earnUsdLabel(entry: ActivityEntry): string | null {
  const usd = entry.earn?.usdValue;
  if ((entry.tokenSymbol ?? "USDC") === "USDC" || usd == null) return null;
  return formatUsdFromString(usd) || null;
}

/** "Jupiter Lend Deposit": what the receipt says happened. */
export function earnReceiptLabel(earn: EarnMovement): string {
  return `${EARN_PROVIDER_NAMES[earn.provider]} ${earnActionLabel(earn)}`;
}

/** A swap this phone sent that the chain has not yet reported. */
export interface PendingSwap {
  /** The Account that sent it; another signed in on this phone never sees it. */
  account: string;
  /**
   * Set when the swap paid a bank payout. Activity waits for the feed, which
   * shows it as the bank send it is rather than a swap into USDC.
   */
  payout?: true;
  signature: string;
  createdAt: string;
  pay: Omit<SwapSide, "decimals"> & { decimals: number };
  receive: Omit<SwapSide, "amountRaw" | "decimals"> & { decimals: number };
  venues: string[];
  /** The chain has confirmed it, as this phone saw for itself. */
  settled?: boolean;
  /** What reached the Account, read from the confirmed transaction. */
  receivedRaw?: string;
}

/**
 * Pending swaps as Activity entries, leaving out any the feed already has.
 *
 * What was paid is known exactly, because the phone signed it. What came back
 * is not known until the swap settles, so the received side carries no
 * precision and the row draws a placeholder in place of its amount.
 */
export function pendingSwapEntries(
  pending: PendingSwap[],
  rows: TransferRow[],
  selfAddress: string
): ActivityEntry[] {
  const reported = new Set(rows.map((row) => row.signature));
  return pending
    .filter(
      (swap) =>
        swap.account === selfAddress &&
        !swap.payout &&
        !reported.has(swap.signature)
    )
    .map((swap) => ({
      id: `swap:${swap.signature}`,
      direction: "send",
      status: swap.settled ? "confirmed" : "pending",
      kind: "transfer",
      isSwap: true,
      merchantName: null,
      mint: swap.pay.mint,
      amountRaw: swap.pay.amountRaw,
      decimals: swap.pay.decimals,
      iconUrl: swap.pay.iconUrl ?? null,
      tokenName: swap.pay.name ?? null,
      tokenSymbol: swap.pay.symbol ?? null,
      self: selfAddress,
      counterparty: "",
      signature: swap.signature,
      memo: null,
      createdAt: swap.createdAt,
      confirmedAt: swap.settled ? swap.createdAt : null,
      swap: {
        pay: swap.pay,
        receive: swap.receivedRaw
          ? { ...swap.receive, amountRaw: swap.receivedRaw }
          : { ...swap.receive, amountRaw: "0", decimals: null },
        venues: [...new Set(swap.venues)],
        receiving: !swap.receivedRaw,
      },
    }));
}

/**
 * The token a bank send was paid for with, when it was not USDC: a sale of
 * SOL to a bank is one swap and one payout in the same transaction.
 */
export function rampSoldSide(entry: ActivityEntry): SwapSide | null {
  const pay = entry.swap?.pay;
  if (!entry.ramp || entry.ramp.direction !== "send" || !pay) return null;
  return pay.mint === getUsdcMint() ? null : pay;
}

/** "USDC → SOL": what a swap traded, in the order the money moved. */
export function swapPairLabel(swap: SwapSummary): string {
  return `${swapSideSymbol(swap.pay)} → ${swapSideSymbol(swap.receive)}`;
}

/** "SOL", or "Token" when nothing names the mint. */
export function swapSideSymbol(side: SwapSide): string {
  return describeToken(side.mint, side.symbol, side.name).symbol || "Token";
}

/** "via AlphaQ + 2 more", or null when the route was not kept. */
export function swapVenueLabel(swap: SwapSummary): string | null {
  const [first, ...rest] = swap.venues;
  if (!first) return null;
  return rest.length > 0
    ? `via ${first} + ${rest.length} more`
    : `via ${first}`;
}

/**
 * One side of a swap as a figure with its ticker: "0.00344 ZEC", "$4.99".
 *
 * Shortened to what a row has room for: four decimals for a whole amount,
 * three significant digits below one. USDC reads as dollars, as everywhere
 * else in Activity.
 */
export function swapAmountLabel(side: SwapSide): string | null {
  if (side.decimals === null) return null;
  const { symbol } = describeToken(side.mint, side.symbol, side.name);
  if (symbol === "USDC")
    return formatDollarsMinor(side.amountRaw, side.decimals);
  const [whole, fraction = ""] = formatRawAmount(
    side.amountRaw,
    side.decimals
  ).split(".");
  const places =
    whole === "0" ? (fraction.match(/^0*/)?.[0].length ?? 0) + 3 : 4;
  const kept = fraction.slice(0, places).replace(/0+$/, "");
  const amount = kept ? `${whole}.${kept}` : whole;
  return symbol ? `${amount} ${symbol}` : amount;
}

/**
 * The token a naira ramp moved: dollars for USDC, or "2 SOL" when a deposit
 * bought another Swap token.
 */
export function rampTokenAmountLabel(entry: ActivityEntry): string {
  const symbol = rampTokenSymbol(entry);
  if (symbol === null)
    return formatDollarsMinor(entry.amountRaw, entry.decimals);
  return (
    swapAmountLabel({
      mint: entry.mint,
      amountRaw: entry.amountRaw,
      decimals: entry.decimals,
      symbol,
      name: entry.tokenName ?? null,
    }) ?? symbol
  );
}

/** The ticker a ramp's token side reads as, or null when it is USDC. */
export function rampTokenSymbol(entry: ActivityEntry): string | null {
  const ramp = entry.ramp;
  if (!ramp?.tokenMint) return null;
  return (
    describeToken(
      entry.mint,
      entry.tokenSymbol ?? ramp.tokenSymbol,
      entry.tokenName
    ).symbol ||
    (ramp.tokenSymbol ?? null)
  );
}

// Newest-first, matching the backend's `createdAt desc, id desc`. ISO 8601
// timestamps share a fixed-width format, so lexical order is chronological.
function byNewestFirst(a: ActivityEntry, b: ActivityEntry): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return 0;
}

// UTC calendar day (`YYYY-MM-DD`) of an ISO 8601 timestamp.
function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

/**
 * Bucket entries into day sections for a `SectionList`. Sections are ordered
 * newest day first and each section's rows newest first — both sorted
 * explicitly rather than relying on input order.
 */
export function groupIntoSections(entries: ActivityEntry[]): ActivitySection[] {
  const buckets = new Map<string, ActivityEntry[]>();
  for (const entry of entries) {
    const key = dayKey(entry.createdAt);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(entry);
    else buckets.set(key, [entry]);
  }

  const sections: ActivitySection[] = [];
  for (const [title, data] of buckets) {
    data.sort(byNewestFirst);
    sections.push({ title, data });
  }
  sections.sort((a, b) => (a.title < b.title ? 1 : a.title > b.title ? -1 : 0));
  return sections;
}

/** Short human label for a row's status/direction. */
export function statusLabel(entry: ActivityEntry): string {
  // A security event has no direction and no amount, so its label is the
  // change itself rather than a money verb.
  if (entry.kind === "security") {
    return entry.securityLabel ?? "Account updated";
  }
  if (entry.kind === "awaiting") {
    return "Needs your approval";
  }
  if (entry.kind === "payment") {
    if (entry.status === "pending") return "Paying…";
    if (entry.status === "failed") return "Failed";
    return "Paid";
  }
  if (entry.earn) {
    if (entry.status === "failed") return "Failed";
    if (entry.status === "pending")
      return entry.earn.action === "deposit" ? "Depositing…" : "Withdrawing…";
    return earnActionLabel(entry.earn);
  }
  // A sale to a bank is a swap on chain, but what happened was a bank send.
  if (entry.isSwap && !entry.ramp) {
    if (entry.status === "pending") return "Swapping…";
    if (entry.status === "failed") return "Failed";
    return "Swapped";
  }
  if (entry.ramp?.refund) return "Refund";
  if (entry.status === "pending") return "Sending…";
  if (entry.status === "failed") return "Failed";
  return entry.direction === "send" ? "Sent" : "Received";
}

/**
 * The rent a swap repays to whoever opened its wrapped SOL account.
 *
 * A real movement, so it stays in the transfers the balance chart walks, but
 * it is plumbing: a third row of 0.002 SOL beside a swap's two sides reads as
 * a fee the Consumer was charged, which it is not.
 */
const SWAP_RENT_REFUND_LAMPORTS = "2039280";

export function isSwapRentRefund(row: TransferRow): boolean {
  return (
    row.swap === true &&
    row.direction === "SEND" &&
    row.mint === WRAPPED_SOL_MINT &&
    row.amountRaw === SWAP_RENT_REFUND_LAMPORTS
  );
}

/**
 * A non-money Account event, shaped as an Activity so it sits in the same feed.
 *
 * Adding a recovery key is the first of these: it changes who can reach the
 * Account, which is exactly the kind of thing a Consumer should be able to find
 * later, and burying it in settings would hide it.
 */
export function securityActivityEntry(params: {
  id: string;
  label: string;
  subject?: string;
  eventKind?: AccountEventRow["kind"];
  signature?: string | null;
  at: string;
  self: string;
}): ActivityEntry {
  return {
    id: params.id,
    direction: "receive",
    status: "confirmed",
    kind: "security",
    securityLabel: params.label,
    securitySubject: params.subject,
    securityKind: params.eventKind,
    merchantName: null,
    mint: "",
    amountRaw: "0",
    decimals: 0,
    self: params.self,
    counterparty: "",
    signature: params.signature ?? null,
    memo: null,
    createdAt: params.at,
    confirmedAt: params.at,
  };
}

/**
 * A Payment a checkout could not finish, shaped as an Activity so it sits in
 * the feed rather than only in a banner.
 *
 * Client-side only, and deliberately not a row the backend hands over: nothing
 * has happened on chain, so there is no transfer to read. It leaves the feed
 * the moment the Payment settles, and the settled Payment arrives as its own
 * entry, so one Payment is never two rows at rest.
 *
 * `pending` rather than a status of its own: it is the one the feed already
 * renders as inactive and unfinished, which is what this is.
 */
export function awaitingPaymentActivityEntry(
  payment: AwaitingPayment,
  selfAddress: string
): ActivityEntry {
  return {
    id: `awaiting:${payment.reference}`,
    direction: "send",
    status: "pending",
    kind: "awaiting",
    merchantName: payment.merchantDisplayName,
    displayCurrency: payment.displayCurrency,
    displayAmountMinor: payment.displayAmountMinor,
    mint: "",
    amountRaw: "0",
    decimals: 0,
    self: selfAddress,
    counterparty: "",
    signature: null,
    memo: null,
    // When the Consumer was asked, not when this was rendered. A timestamp
    // computed here would move on every render and drift between the row's
    // sort position and the day it is filed under.
    createdAt: payment.deferredAt,
    confirmedAt: null,
  };
}

/**
 * What an arrival toast says: the amount and the asset, in the Consumer's
 * terms.
 *
 * Deliberately not the dollar value. "Received 5 SOL" is what happened; the
 * dollars are a rendering of it, and the activity row already carries them.
 */
export function arrivalLabel(row: TransferRow): string {
  const decimals = row.decimals ?? DEFAULT_DECIMALS;
  if (row.ramp?.refund)
    return `Refunded ${formatDollarsMinor(row.amountRaw, decimals)}`;
  // A naira deposit arrives as the naira the Consumer paid in.
  if (row.ramp)
    return `Received ${formatNaira(row.ramp.fiatAmountMinor, row.ramp.fiatDecimals)}`;
  const { symbol } = describeToken(row.mint, row.tokenSymbol, row.tokenName);
  if (symbol === "USDC")
    return `Received ${formatDollarsMinor(row.amountRaw, decimals)}`;
  const amount = formatTokenAmount(
    Number(row.amountRaw) / 10 ** decimals,
    decimals
  );
  return symbol ? `Received ${amount} ${symbol}` : `Received ${amount}`;
}

/**
 * How an account event reads in the feed.
 *
 * Written out per kind rather than assembled from the kind and the subject,
 * because these are the sentences a Consumer will scan when they are trying to
 * work out whether something happened to their account without them.
 */
function describeEvent(event: AccountEventRow): {
  label: string;
  subject?: string;
} {
  const subject = event.subject ?? undefined;
  switch (event.kind) {
    case "recovery_key_added":
      return { label: "Added Recovery Key", subject };
    case "recovery_key_removed":
      return { label: "Removed Recovery Key", subject };
    case "wallet_renamed":
      return {
        label: event.previousSubject ? "Renamed Account" : "Named Account",
        subject,
      };
  }
}

/**
 * Turns an account event into a feed entry.
 *
 * Ids are prefixed because the list keys on `id` alone and these come from a
 * different table than the transfers beside them.
 */
export function mapAccountEventToActivityEntry(
  event: AccountEventRow,
  selfAddress: string
): ActivityEntry {
  const { label, subject } = describeEvent(event);
  return securityActivityEntry({
    id: `event:${event.id}`,
    label,
    subject,
    eventKind: event.kind,
    signature: event.signature,
    at: event.occurredAt,
    self: selfAddress,
  });
}
