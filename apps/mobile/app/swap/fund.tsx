import React, { useMemo, useState } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { useBalances } from "@/hooks/useBalances";
import { useDisplayRates } from "@/hooks/useDisplayRates";
import { usePalette } from "@/hooks/usePalette";
import { apiClient } from "@/utils/apiClient";
import { cn } from "@/utils/cn";
import { getUsdcMint } from "@/utils/cluster";
import { displayMoney } from "@/utils/display-money";
import {
  type FiatLimits,
  nairaAllowanceKnown,
  nairaLimitState,
} from "@/utils/fiat";
import { NAIRA_TOKEN, usdcForNaira } from "@/utils/nairaSwap";
import { formatRawAmountShort, type SwapToken } from "@/utils/swap";
import { useSwapPair } from "@/utils/swapPair";

type Mark = Pick<SwapToken, "mint" | "symbol" | "iconUrl">;
type Route = "/swap/review" | "/swap/deposit";

/** Set while an option cannot be used: why, and the step that would fix it. */
interface Blocked {
  reason: string;
  fix?: { text: string; onPress: () => void };
}

interface Option {
  route: Route;
  mark: Mark;
  title: string;
  meta: string;
  blocked?: Blocked;
}

function ngn(minor: string | bigint) {
  return displayMoney("NGN", minor.toString());
}

/**
 * Why a bank transfer cannot cover this amount today, or null when it can.
 * `canRaise` is whether verifying would make room for it.
 */
function bankBlock(limits: FiatLimits, amountMinor: bigint) {
  const state = nairaLimitState(limits, "receive", amountMinor);
  if (state === "ok") return null;
  const left = nairaAllowanceKnown(limits, "receive") ?? 0n;
  if (state === "verify") {
    return {
      reason: `Only ${ngn(left)} left on today's limit.`,
      canRaise: true,
    };
  }
  return {
    reason:
      limits.verified || !limits.verifiedLimitMinor
        ? `Only ${ngn(left)} left today. More frees up as the 24 hours pass.`
        : `Over the ${ngn(limits.verifiedLimitMinor)} daily maximum. Try a smaller amount.`,
    canRaise: false,
  };
}

/**
 * Where the naira for a purchase comes from: dollars already in the Account,
 * or a transfer from a bank. Picking one and continuing opens its review.
 */
export default function FundNairaSwap() {
  const router = useRouter();
  const { naira: nairaParam } = useLocalSearchParams<{ naira: string }>();
  const naira = Number(nairaParam) || 0;
  const amountMinor = BigInt(Math.round(naira * 100));
  const { receive } = useSwapPair();
  const { tokens } = useBalances();
  const { data: rates } = useDisplayRates();
  const limits = useQuery({
    queryKey: ["fiat", "limits"],
    queryFn: () => apiClient.fiatLimits(),
  });
  const usdcMint = getUsdcMint();

  const usdcNeeded = usdcForNaira(naira, rates?.perUsd.NGN ?? 0);
  const usdcHeld = useMemo(
    () => tokens.find((t) => t.mint === usdcMint)?.amountRaw ?? "0",
    [tokens, usdcMint]
  );
  const enoughUsdc =
    usdcNeeded !== "0" && BigInt(usdcHeld) >= BigInt(usdcNeeded);
  const block = limits.data ? bankBlock(limits.data, amountMinor) : null;

  const options: Option[] = [];
  // Buying USDC with USDC is no purchase at all.
  if (receive.mint !== usdcMint) {
    options.push({
      route: "/swap/review",
      mark: { mint: usdcMint, symbol: "USDC", iconUrl: null },
      title: "Use my USDC",
      meta: `Instant · ${formatRawAmountShort(usdcNeeded, 6, 2)} USDC`,
      blocked: enoughUsdc
        ? undefined
        : {
            reason: `You have ${formatRawAmountShort(usdcHeld, 6, 2)} USDC, not enough for this.`,
          },
    });
  }
  options.push({
    route: "/swap/deposit",
    mark: NAIRA_TOKEN,
    title: "Bank transfer",
    meta: limits.data
      ? "About 5 min · Any Nigerian bank app"
      : "Checking your limit…",
    blocked: block
      ? {
          reason: block.reason,
          fix: block.canRaise
            ? {
                text: "Raise my limit",
                onPress: () => router.push("/verify-identity"),
              }
            : undefined,
        }
      : undefined,
  });

  const usable = (option: Option) =>
    !option.blocked &&
    (option.route !== "/swap/deposit" || limits.data !== undefined);
  const [picked, setPicked] = useState<Route | null>(null);
  const firstUsable = options.find(usable)?.route ?? null;
  const selected =
    picked && options.some((o) => o.route === picked && usable(o))
      ? picked
      : firstUsable;

  const proceed = () => {
    if (!selected) return;
    router.push({ pathname: selected, params: { naira: String(naira) } });
  };

  return (
    <FeatureScreen
      leave="back"
      footer={
        <PillButton title="Continue" disabled={!selected} onPress={proceed} />
      }
    >
      <Typography
        accessibilityRole="header"
        weight="700"
        className="mt-2 text-[30px] leading-[36px] tracking-[-0.8px] text-ink"
      >
        How do you want to pay?
      </Typography>
      <Typography
        weight="500"
        className="mt-2 text-[14px] leading-[20px] text-foreground/55"
      >
        {`${ngn(amountMinor)} for ${receive.symbol}`}
      </Typography>

      <View accessibilityRole="radiogroup" className="mt-8 gap-3">
        {options.map((option) => (
          <PayOption
            key={option.route}
            option={option}
            selected={selected === option.route}
            disabled={!usable(option)}
            onSelect={() => setPicked(option.route)}
          />
        ))}
      </View>
    </FeatureScreen>
  );
}

function PayOption({
  option,
  selected,
  disabled,
  onSelect,
}: {
  option: Option;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const palette = usePalette();
  const { mark, title, meta, blocked } = option;

  return (
    <View
      className={cn(
        "rounded-2xl border-[1.5px] bg-card",
        selected ? "border-ink" : "border-foreground/10"
      )}
    >
      <HapticPressable
        accessibilityRole="radio"
        accessibilityLabel={`${title}. ${blocked ? blocked.reason : meta}`}
        accessibilityState={{ selected, disabled }}
        disabled={disabled}
        feedback="selection"
        scaleOnPress={false}
        onPress={onSelect}
        className="flex-row items-center gap-3 px-4 py-3.5"
      >
        <View className={cn(disabled && "opacity-40")}>
          <TokenMark
            mint={mark.mint}
            label={mark.symbol}
            iconUrl={mark.iconUrl}
            size={36}
          />
        </View>
        <View className={cn("flex-1", disabled && "opacity-40")}>
          <Typography variant="title2" weight="600" className="text-ink">
            {title}
          </Typography>
          <Typography variant="body" className="mt-0.5 text-foreground/55">
            {meta}
          </Typography>
        </View>
        <Ionicons
          name={selected ? "radio-button-on" : "radio-button-off"}
          size={22}
          color={selected ? palette.ink : palette.fg(disabled ? 0.12 : 0.25)}
        />
      </HapticPressable>
      {blocked ? (
        <View className="mx-3 mb-3 flex-row gap-2 rounded-xl bg-warning/15 px-3 py-2.5">
          <Ionicons name="alert-circle" size={16} color={palette.warning} />
          <View className="flex-1">
            <Typography variant="body" weight="500" className="text-ink">
              {blocked.reason}
            </Typography>
            {blocked.fix ? (
              <HapticPressable
                accessibilityRole="button"
                feedback="selection"
                scaleOnPress={false}
                hitSlop={8}
                onPress={blocked.fix.onPress}
                className="mt-1 self-start"
              >
                <Typography
                  variant="body"
                  weight="600"
                  className="text-ink underline"
                >
                  {blocked.fix.text}
                </Typography>
              </HapticPressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
