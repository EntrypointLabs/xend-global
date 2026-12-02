import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { ReviewRows, type ReviewRow } from "@/components/swap/ReviewRows";
import { SwapReviewHeader } from "@/components/swap/SwapReviewHeader";
import type { BankRecipient } from "@/components/ui/organisms/send/bankAccount";
import { groupAccountNumber } from "@/components/ui/organisms/send/bankAccount";
import { useToast } from "@/contexts/ToastContext";
import { useNairaPayout, type PayoutPlan } from "@/hooks/useNairaPayout";
import { usePalette } from "@/hooks/usePalette";
import { displayMoney } from "@/utils/display-money";
import { NAIRA_TOKEN } from "@/utils/nairaSwap";
import { formatRawAmountShort } from "@/utils/swap";
import { useSwapPair } from "@/utils/swapPair";

type State =
  | { kind: "preparing" }
  | { kind: "failed"; reason: string }
  | { kind: "review"; plan: PayoutPlan };

/**
 * The last look before a sale is paid out. The payout order already exists,
 * so the naira shown is what the bank account receives.
 */
export default function ReviewPayout() {
  const router = useRouter();
  const palette = usePalette();
  const { showToast } = useToast();
  const params = useLocalSearchParams<{
    amountRaw: string;
    bankCode: string;
    bankName: string;
    accountNumber: string;
    accountName: string;
  }>();
  const { pay } = useSwapPair();
  const token = useRef(pay).current;
  const recipient: BankRecipient = {
    bankCode: params.bankCode,
    bankName: params.bankName,
    accountNumber: params.accountNumber,
    accountName: params.accountName,
  };
  const { prepare, confirm, isExecuting } = useNairaPayout();
  const [state, setState] = useState<State>({ kind: "preparing" });
  const [sending, setSending] = useState(false);

  const load = async () => {
    setState({ kind: "preparing" });
    const prepared = await prepare(token, params.amountRaw, recipient);
    if (prepared.status === "verify") {
      router.replace("/verify-identity");
      return;
    }
    setState(
      prepared.status === "review"
        ? { kind: "review", plan: prepared.plan }
        : { kind: "failed", reason: prepared.reason }
    );
  };

  useEffect(() => {
    void load();
    // Prepared once per visit: each run opens a payout order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = async () => {
    if (state.kind !== "review" || sending) return;
    setSending(true);
    try {
      const start = await confirm(state.plan, token);
      if (start.status === "canceled") return;
      if (start.status === "failed") {
        showToast(start.reason);
        return;
      }
      router.dismissAll();
      router.replace("/(tabs)");
    } finally {
      setSending(false);
    }
  };

  if (state.kind !== "review") {
    return (
      <FeatureScreen
        leave="back"
        scroll={false}
        footer={
          state.kind === "failed" ? (
            <PillButton title="Try again" onPress={() => void load()} />
          ) : undefined
        }
      >
        <View className="flex-1 items-center justify-center pb-16">
          {state.kind === "preparing" ? (
            <>
              <ActivityIndicator color={palette.ink} />
              <Typography
                weight="500"
                className="mt-4 text-center text-[15px] text-foreground/55"
              >
                Pricing your payout…
              </Typography>
            </>
          ) : (
            <Typography
              weight="500"
              className="max-w-[300px] text-center text-[15px] leading-[21px] text-foreground/70"
            >
              {state.reason}
            </Typography>
          )}
        </View>
      </FeatureScreen>
    );
  }

  const { plan } = state;
  const naira = displayMoney("NGN", plan.order.quote.credit.amountMinor);
  const rows: ReviewRow[] = [
    {
      label: "To",
      value: recipient.accountName,
      note: `${recipient.bankName} · ${groupAccountNumber(recipient.accountNumber)}`,
    },
    { label: "Arrives", value: "In about 5 minutes" },
  ];

  return (
    <FeatureScreen
      leave="back"
      footer={
        <PillButton
          title={sending || isExecuting ? "Sending…" : "Confirm and send"}
          loading={sending || isExecuting}
          onPress={() => void send()}
        />
      }
    >
      <SwapReviewHeader
        from={token}
        to={NAIRA_TOKEN}
        amount={naira}
        note={`For ${formatRawAmountShort(params.amountRaw, token.decimals)} ${token.symbol}`}
      />

      <View className="mt-8">
        <ReviewRows rows={rows} />
      </View>
      {plan.quote ? (
        <Typography
          weight="500"
          className="mt-4 px-2 text-center text-[13px] leading-[18px] text-foreground/45"
        >
          {`Your ${token.symbol} becomes USDC and goes to the bank in one step. Any USDC left over stays in your Account.`}
        </Typography>
      ) : null}
    </FeatureScreen>
  );
}
