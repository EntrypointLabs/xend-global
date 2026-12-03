import { useCallback } from "react";
import * as Crypto from "expo-crypto";
import * as Sentry from "@sentry/react-native";
import { useQueryClient } from "@tanstack/react-query";

import { useExecuteSwap } from "@/hooks/useExecuteSwap";
import { useUserId } from "@/hooks/useUserId";
import { useSendExecutor } from "@/hooks/useSendExecutor";
import type { BankRecipient } from "@/components/ui/organisms/send/bankAccount";
import { apiClient } from "@/utils/apiClient";
import { getUsdcMint } from "@/utils/cluster";
import {
  bankOrderFundable,
  fiatErrorCode,
  fiatErrorMessage,
  type FiatOrder,
} from "@/utils/fiat";
import { payoutRetryAmount } from "@/utils/nairaSwap";
import {
  isSwapQuoteExpired,
  type SwapQuote,
  type SwapToken,
} from "@/utils/swap";
import { bindSwapQuote } from "@/utils/swapTerms";

const SOMETHING_WRONG = "Something went wrong. Nothing was sent.";
const ORDER_EXPIRED =
  "This transfer timed out. Nothing was sent. Go back and try again.";
const TOO_SMALL =
  "That's too little to cover the bank transfer fee. Try a larger amount.";
const PRICE_MOVED =
  "The price moved. Nothing was sent. Go back to see the new amount.";

/** A bank payout ready to confirm: the partner's order and how it is paid. */
export interface PayoutPlan {
  order: FiatOrder;
  /** The swap into USDC that funds it, or null when selling USDC itself. */
  quote: SwapQuote | null;
  depositRaw: string;
}

export type PayoutPrepared =
  | { status: "review"; plan: PayoutPlan }
  | { status: "verify" }
  | { status: "failed"; reason: string };

export type PayoutStart =
  | { status: "sending" }
  | { status: "canceled" }
  | { status: "failed"; reason: string };

const USDC: SwapToken = {
  mint: getUsdcMint(),
  symbol: "USDC",
  name: "USD Coin",
  decimals: 6,
  iconUrl: null,
};

/**
 * Selling a token to a Nigerian bank account.
 *
 * The payout partner takes USDC, so any other token is swapped first. Both
 * happen in one transaction under one confirmation: the swap pays the vault,
 * and the vault pays the partner's deposit out of it. The partner adds its
 * fee on top of what it is asked to pay, so the order is sized to fit inside
 * what is being sold rather than drawing on the rest of the Account.
 */
export function useNairaPayout() {
  const queryClient = useQueryClient();
  const userId = useUserId();
  const { execute, isExecuting } = useExecuteSwap();
  const { fundBank } = useSendExecutor();

  const prepare = useCallback(
    async (
      pay: SwapToken,
      amountRaw: string,
      recipient: BankRecipient
    ): Promise<PayoutPrepared> => {
      try {
        let quote: SwapQuote | null = null;
        let available = BigInt(amountRaw);
        if (pay.mint !== USDC.mint) {
          quote = await payoutQuote(pay.mint, amountRaw);
          if (!quote) return { status: "failed", reason: SOMETHING_WRONG };
          available = BigInt(quote.minOutAmountRaw);
        }

        const routeId = await queryClient.fetchQuery({
          queryKey: ["fiat", "bank-send-route", userId],
          queryFn: () => apiClient.fiatBankSendRoute(),
          staleTime: 5 * 60_000,
        });
        let opened = await openOrder(routeId, available, recipient);
        if (opened.status !== "opened") return opened;
        let deposit = depositOf(opened.order);
        const retry = payoutRetryAmount(available, deposit);
        if (retry !== null) {
          await releaseOrder(opened.order.id);
          opened = await openOrder(routeId, retry, recipient);
          if (opened.status !== "opened") return opened;
          deposit = depositOf(opened.order);
        }
        // Covers a fee that eats the whole sale, where there is no retry.
        if (deposit > available) {
          await releaseOrder(opened.order.id);
          return {
            status: "failed",
            reason: retry === null ? TOO_SMALL : PRICE_MOVED,
          };
        }
        return {
          status: "review",
          plan: { order: opened.order, quote, depositRaw: deposit.toString() },
        };
      } catch (err) {
        if (fiatErrorCode(err) === "VERIFICATION_REQUIRED")
          return { status: "verify" };
        const reason = fiatErrorMessage(err);
        if (!reason)
          Sentry.captureException(err, { tags: { surface: "swap.payout" } });
        return { status: "failed", reason: reason ?? SOMETHING_WRONG };
      }
    },
    [queryClient, userId]
  );

  const confirm = useCallback(
    async (plan: PayoutPlan, pay: SwapToken): Promise<PayoutStart> => {
      if (!plan.quote) {
        const start = await fundBank(plan.order);
        if (start.status === "cancelled") return { status: "canceled" };
        return start;
      }
      // A price lives thirty seconds; a review can sit longer. A fresh one
      // still has to cover the deposit the partner is waiting for.
      let quote = plan.quote;
      if (isSwapQuoteExpired(quote, Date.now())) {
        let fresh: SwapQuote | null;
        try {
          fresh = await payoutQuote(pay.mint, quote.amountInRaw);
        } catch (err) {
          const reason = fiatErrorMessage(err);
          if (!reason)
            Sentry.captureException(err, { tags: { surface: "swap.payout" } });
          return { status: "failed", reason: reason ?? SOMETHING_WRONG };
        }
        if (!fresh || BigInt(fresh.minOutAmountRaw) < BigInt(plan.depositRaw))
          return { status: "failed", reason: PRICE_MOVED };
        quote = fresh;
      }
      const { depositAddress } = plan.order.instructions;
      if (!depositAddress) return { status: "failed", reason: SOMETHING_WRONG };
      if (!bankOrderFundable(plan.order))
        return { status: "failed", reason: ORDER_EXPIRED };
      const outcome = await execute(
        quote,
        { pay, receive: USDC },
        {
          orderId: plan.order.id,
          to: depositAddress,
          mint: USDC.mint,
          amountRaw: plan.depositRaw,
        }
      );
      if (outcome.status === "failed")
        return { status: "failed", reason: outcome.message };
      if (outcome.status === "canceled") return { status: "canceled" };
      void queryClient.invalidateQueries({ queryKey: ["fiat"] });
      return { status: "sending" };
    },
    [execute, fundBank, queryClient]
  );

  return { prepare, confirm, isExecuting };
}

async function payoutQuote(
  inputMint: string,
  amountRaw: string
): Promise<SwapQuote | null> {
  const request = { inputMint, outputMint: USDC.mint, amountRaw };
  return bindSwapQuote(
    request,
    await apiClient.swapQuote({ ...request, payout: true })
  );
}

/**
 * The order opened only to learn the fee would otherwise count against the
 * daily limit next to its replacement. Failing to release it costs headroom,
 * never money, so it does not stop the payout.
 */
async function releaseOrder(id: string): Promise<void> {
  try {
    await apiClient.fiatReleaseOrder(id);
  } catch (err) {
    Sentry.captureException(err, { tags: { surface: "swap.payout.release" } });
  }
}

function depositOf(order: FiatOrder): bigint {
  return BigInt(order.instructions.depositAmount?.amountMinor ?? "0");
}

async function openOrder(
  routeId: string,
  usdcRaw: bigint,
  recipient: BankRecipient
): Promise<
  | { status: "opened"; order: FiatOrder }
  | Exclude<PayoutPrepared, { status: "review" }>
> {
  const quote = await apiClient.fiatQuote(routeId, usdcRaw.toString(), "debit");
  if (quote.verification?.limitReached)
    return {
      status: "failed",
      reason: "That's more than you can send to a bank today.",
    };
  if (quote.verification?.verificationRequired) return { status: "verify" };
  const order = await apiClient.fiatCreateOrder(quote.id, Crypto.randomUUID(), {
    bankCode: recipient.bankCode,
    accountNumber: recipient.accountNumber,
  });
  const i = order.instructions;
  if (
    i.kind !== "crypto_transfer" ||
    !i.depositAddress ||
    i.depositAmount?.currency !== "USDC"
  ) {
    Sentry.captureException(new Error("payout order without deposit"), {
      tags: { surface: "swap.payout" },
    });
    return { status: "failed", reason: SOMETHING_WRONG };
  }
  return { status: "opened", order };
}
