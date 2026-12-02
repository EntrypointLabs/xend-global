import React from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";
import type { SwapToken } from "@/utils/swap";

type Mark = Pick<SwapToken, "mint" | "symbol" | "iconUrl">;

const MARK = 56;
const BADGE = 24;

/** A token's badge, with a smaller one on its corner for what it is paid in. */
function PairMark({ token, paidIn }: { token: Mark; paidIn?: Mark }) {
  return (
    <View style={{ width: MARK, height: MARK }}>
      <TokenMark
        mint={token.mint}
        label={token.symbol}
        iconUrl={token.iconUrl}
        size={MARK}
      />
      {paidIn ? (
        <View className="absolute -bottom-1 -right-1 rounded-full border-[3px] border-background">
          <TokenMark
            mint={paidIn.mint}
            label={paidIn.symbol}
            iconUrl={paidIn.iconUrl}
            size={BADGE}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Three chevrons that darken toward what is received. */
function Flow() {
  const palette = usePalette();
  return (
    <View className="flex-row items-center" importantForAccessibility="no">
      {[0.2, 0.45, 1].map((opacity) => (
        <View key={opacity} className="-mx-[3px]">
          <Ionicons
            name="chevron-forward"
            size={20}
            color={palette.fg(opacity)}
          />
        </View>
      ))}
    </View>
  );
}

/**
 * The top of every Swap review: what goes in and what comes out, then the
 * amount received and one line under it.
 */
export function SwapReviewHeader({
  from,
  fromPaidIn,
  to,
  amount,
  pending = false,
  note,
  error = false,
}: {
  from: Mark;
  /** What actually leaves the Account, when `from` is only how it is priced. */
  fromPaidIn?: Mark;
  to: Mark;
  amount: string;
  pending?: boolean;
  note: string;
  error?: boolean;
}) {
  return (
    <View className="mt-6 items-center">
      <View
        accessible
        accessibilityLabel={`${from.symbol} to ${to.symbol}`}
        className="flex-row items-center gap-4"
      >
        <PairMark token={from} paidIn={fromPaidIn} />
        <Flow />
        <PairMark token={to} />
      </View>
      <Typography
        accessibilityRole="header"
        weight="700"
        className={cn(
          "mt-6 text-center text-[36px] leading-[42px] tracking-[-0.9px]",
          pending ? "text-foreground/30" : "text-ink"
        )}
      >
        {amount}
      </Typography>
      <Typography
        weight="500"
        className={cn(
          "mt-1 text-center text-[15px]",
          error ? "text-destructive" : "text-foreground/55"
        )}
      >
        {note}
      </Typography>
    </View>
  );
}
