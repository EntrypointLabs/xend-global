import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Crypto from "expo-crypto";
import { useQueryClient } from "@tanstack/react-query";

import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { NairaOrderStage } from "@/components/ui/organisms/naira/NairaOrderStages";
import { usePalette } from "@/hooks/usePalette";
import { apiClient } from "@/utils/apiClient";
import { getUsdcMint } from "@/utils/cluster";
import { fiatErrorCode, fiatErrorMessage } from "@/utils/fiat";
import { useSwapPair } from "@/utils/swapPair";

const ROUTE_ID = "paj:ngn-usdc";

type State =
  | { kind: "opening" }
  | { kind: "failed"; message: string }
  | { kind: "order"; orderId: string; watching: boolean };

/**
 * Buying with a bank transfer. The partner opens an account for this one
 * deposit and delivers the chosen token, so the review is the account itself.
 */
export default function DepositNairaSwap() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const palette = usePalette();
  const { naira: nairaParam } = useLocalSearchParams<{ naira: string }>();
  const naira = Number(nairaParam) || 0;
  const { receive } = useSwapPair();
  // Read once: the order is for the token chosen when this screen opened.
  const receiveMint = useRef(receive.mint).current;
  const [state, setState] = useState<State>({ kind: "opening" });

  const open = useCallback(async () => {
    setState({ kind: "opening" });
    try {
      const mint = receiveMint === getUsdcMint() ? undefined : receiveMint;
      const quote = await apiClient.fiatQuote(
        ROUTE_ID,
        String(naira * 100),
        "debit",
        mint
      );
      if (quote.verification?.verificationRequired) {
        router.replace("/verify-identity");
        return;
      }
      if (quote.verification?.limitReached) {
        setState({
          kind: "failed",
          message:
            "That's more than you can add in 24 hours. Try a smaller amount.",
        });
        return;
      }
      const order = await apiClient.fiatCreateOrder(
        quote.id,
        Crypto.randomUUID(),
        {}
      );
      void queryClient.invalidateQueries({ queryKey: ["fiat"] });
      setState({ kind: "order", orderId: order.id, watching: false });
    } catch (err) {
      if (fiatErrorCode(err) === "VERIFICATION_REQUIRED") {
        router.replace("/verify-identity");
        return;
      }
      setState({
        kind: "failed",
        message:
          fiatErrorMessage(err) ??
          "We couldn't set up your deposit. Nothing was charged. Try again.",
      });
    }
  }, [naira, receiveMint, router, queryClient]);

  useEffect(() => {
    void open();
  }, [open]);

  if (state.kind === "order") {
    return (
      <NairaOrderStage
        orderId={state.orderId}
        watching={state.watching}
        onSent={() => setState({ ...state, watching: true })}
        onRestart={() => router.back()}
      />
    );
  }

  return (
    <FeatureScreen
      leave="back"
      scroll={false}
      footer={
        state.kind === "failed" ? (
          <PillButton title="Try again" onPress={() => void open()} />
        ) : undefined
      }
    >
      <View className="flex-1 items-center justify-center pb-16">
        {state.kind === "opening" ? (
          <>
            <ActivityIndicator color={palette.ink} />
            <Typography
              weight="500"
              className="mt-4 text-center text-[15px] text-foreground/55"
            >
              Getting your bank details…
            </Typography>
          </>
        ) : (
          <Typography
            weight="500"
            className="max-w-[300px] text-center text-[15px] leading-[21px] text-foreground/70"
          >
            {state.message}
          </Typography>
        )}
      </View>
    </FeatureScreen>
  );
}
