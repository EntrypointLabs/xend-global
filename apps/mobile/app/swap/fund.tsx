import React, { useMemo } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { useBalances } from "@/hooks/useBalances";
import { useDisplayRates } from "@/hooks/useDisplayRates";
import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";
import { getUsdcMint } from "@/utils/cluster";
import { displayMoney } from "@/utils/display-money";
import { NAIRA_TOKEN, usdcForNaira } from "@/utils/nairaSwap";
import { formatRawAmountShort, type SwapToken } from "@/utils/swap";
import { useSwapPair } from "@/utils/swapPair";

/**
 * Where the naira for a purchase comes from: dollars already in the Account,
 * or a transfer from a bank. Choosing one opens its review.
 */
export default function FundNairaSwap() {
  const router = useRouter();
  const { naira: nairaParam } = useLocalSearchParams<{ naira: string }>();
  const naira = Number(nairaParam) || 0;
  const { receive } = useSwapPair();
  const { tokens } = useBalances();
  const { data: rates } = useDisplayRates();
  const usdcMint = getUsdcMint();

  const usdcNeeded = usdcForNaira(naira, rates?.perUsd.NGN ?? 0);
  const usdcHeld = useMemo(
    () => tokens.find((t) => t.mint === usdcMint)?.amountRaw ?? "0",
    [tokens, usdcMint]
  );
  const enoughUsdc =
    usdcNeeded !== "0" && BigInt(usdcHeld) >= BigInt(usdcNeeded);
  // Buying USDC with USDC is no purchase at all.
  const offerUsdc = receive.mint !== usdcMint;

  const go = (pathname: "/swap/review" | "/swap/deposit") =>
    router.push({ pathname, params: { naira: String(naira) } });

  return (
    <FeatureScreen leave="back">
      <Typography
        accessibilityRole="header"
        variant="h5"
        weight="700"
        className="mt-2 tracking-[-0.4px] text-ink"
      >
        How do you want to pay?
      </Typography>
      <Typography variant="title2" className="mt-1 text-foreground/55">
        {`${displayMoney("NGN", String(naira * 100))} for ${receive.symbol}`}
      </Typography>

      <View className="mt-8 gap-3">
        {offerUsdc ? (
          <PaymentOption
            mark={{ mint: usdcMint, symbol: "USDC", iconUrl: null }}
            title="Use my USDC"
            body={
              enoughUsdc
                ? `Instant · ${formatRawAmountShort(usdcNeeded, 6, 2)} USDC from your balance`
                : `You have ${formatRawAmountShort(usdcHeld, 6, 2)} USDC, not enough`
            }
            disabled={!enoughUsdc}
            onPress={() => go("/swap/review")}
          />
        ) : null}
        <PaymentOption
          mark={NAIRA_TOKEN}
          title="Bank transfer"
          body="About 5 min · From any bank app"
          onPress={() => go("/swap/deposit")}
        />
      </View>
    </FeatureScreen>
  );
}

function PaymentOption({
  mark,
  title,
  body,
  disabled = false,
  onPress,
}: {
  mark: Pick<SwapToken, "mint" | "symbol" | "iconUrl">;
  title: string;
  body: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const palette = usePalette();
  return (
    <HapticPressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${body}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      feedback="selection"
      onPress={onPress}
      className={cn(
        "flex-row items-center gap-4 rounded-2xl border border-foreground/10 bg-card p-4",
        disabled && "opacity-45"
      )}
    >
      <TokenMark
        mint={mark.mint}
        label={mark.symbol}
        iconUrl={mark.iconUrl}
        size={40}
      />
      <View className="flex-1">
        <Typography variant="title2" weight="600" className="text-ink">
          {title}
        </Typography>
        <Typography variant="body" className="mt-0.5 text-foreground/55">
          {body}
        </Typography>
      </View>
      <Ionicons name="chevron-forward" size={18} color={palette.fg(0.35)} />
    </HapticPressable>
  );
}
