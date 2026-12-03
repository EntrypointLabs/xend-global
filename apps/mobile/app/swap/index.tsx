import React, { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Redirect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { GlassButton } from "@/components/ui/atoms/Glass";
import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { ScreenLayout } from "@/components/ui/layout";
import { TokenPickerSheet } from "@/components/swap/TokenPickerSheet";
import { useFeature } from "@/hooks/useFeature";
import { usePalette } from "@/hooks/usePalette";
import { useBalances } from "@/hooks/useBalances";
import { useSwapQuote } from "@/hooks/useSwapQuote";
import { useExecuteSwap } from "@/hooks/useExecuteSwap";
import { useToast } from "@/contexts/ToastContext";
import { useDisplayRates } from "@/hooks/useDisplayRates";
import { getUsdcMint } from "@/utils/cluster";
import {
  MIN_NAIRA,
  MIN_PAYOUT_NAIRA,
  nairaForUsdc,
  nairaSwapMode,
  usdcForNaira,
} from "@/utils/nairaSwap";
import {
  formatRawAmount,
  formatRawAmountShort,
  toAmountInput,
  toRawAmount,
  type SwapToken,
} from "@/utils/swap";
import { flipSwapPair, useSwapPair, type SwapSide } from "@/utils/swapPair";
import { cn } from "@/utils/cn";
import { bucketAmount, trackFlow } from "@/utils/analytics";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"];

/** Long enough to follow a pill across the divider, short enough not to wait on. */
const SWITCH_MS = 320;

/** How far, in points, one pill steps aside to let the other by. */
const PASSING_ROOM = 56;

/** The route survives the flag, so a deep link can still land here. */
export default function SwapRoute() {
  const enabled = useFeature("swap");
  if (!enabled) return <Redirect href="/" />;
  // Every Account can swap. One set up before Swap does it on an allowance
  // from its vault, which the backend chooses and the signing check reads as
  // the same swap, so there is nothing to turn on first.
  return <SwapScreen />;
}

/**
 * Swap between the Consumer's assets.
 *
 * The keypad drives the "you pay" amount; the receive side stays blank until a
 * live price arrives, because showing a converted figure without a real rate
 * would be inventing a price the Consumer might act on.
 */
function SwapScreen() {
  const router = useRouter();
  const palette = usePalette();
  const { showToast } = useToast();
  const { tokens } = useBalances();

  const { pay: payToken, receive: receiveToken } = useSwapPair();
  const [amount, setAmount] = useState("0");

  useEffect(() => {
    trackFlow("swap").started();
  }, []);

  // An amount belongs to the asset it was typed for: 5 SOL is not 5 USDC.
  useEffect(() => setAmount("0"), [payToken.mint]);

  // Switching the pair is shown, not just done: each pill travels to the
  // other row, so the eye can follow which asset went where. A pill keeps the
  // asset it is carrying for the whole trip. Swapping the contents of two
  // pills that stay put would be the same instant change with a delay.
  const [switched, setSwitched] = useState(false);
  const [rowWidth, setRowWidth] = useState(0);
  const travelled = useSharedValue(0);
  const payRowY = useSharedValue(0);
  const receiveRowY = useSharedValue(0);
  const reduceMotion = useReducedMotion();

  // Each animated view below carries its animated style and nothing else.
  // A class name on the same view is resolved into that style prop too, and
  // the two together overflow the stack when the animation is inspected.
  const upperPillStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: travelled.value * (receiveRowY.value - payRowY.value) },
      // Swings wide of the other pill on the way, so the two pass each other
      // instead of sliding through one another.
      { translateX: -Math.sin(Math.PI * travelled.value) * PASSING_ROOM },
    ],
  }));
  const lowerPillStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: travelled.value * (payRowY.value - receiveRowY.value) },
    ],
  }));
  const switchIconStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${travelled.value * 180}deg` }],
  }));

  const switchPair = () => {
    const next = !switched;
    setSwitched(next);
    flipSwapPair();
    travelled.value = reduceMotion
      ? Number(next)
      : withTiming(Number(next), {
          duration: SWITCH_MS,
          easing: Easing.bezier(0.65, 0, 0.35, 1),
        });
  };
  // The pill laid out in the upper row sits in the lower one once switched,
  // and so stands for the other side of the swap.
  const upperSide: SwapSide = switched ? "receive" : "pay";
  const lowerSide: SwapSide = switched ? "pay" : "receive";
  const sideToken = (side: SwapSide) =>
    side === "pay" ? payToken : receiveToken;
  const sideLabel = (side: SwapSide) =>
    side === "pay" ? "Choose what you pay with" : "Choose what you receive";

  const heldRaw = useMemo(
    () => tokens.find((t) => t.mint === payToken.mint)?.amountRaw ?? "0",
    [tokens, payToken.mint]
  );
  // The label is a short reminder of what is held. Tapping MAX fills the
  // exact balance, to the last decimal place, whatever the label shows.
  const payBalance = formatRawAmountShort(heldRaw, payToken.decimals);

  const amountRaw = useMemo(
    () => toRawAmount(amount, payToken.decimals),
    [amount, payToken.decimals]
  );
  // Compared as whole numbers of the smallest unit, so the full balance is
  // within the balance and one unit more is not.
  const withinBalance =
    amountRaw !== "0" && BigInt(amountRaw) <= BigInt(heldRaw);

  const payEverything = () => {
    if (heldRaw === "0") return;
    setAmount(toAmountInput(heldRaw, payToken.decimals));
  };

  // Naira on one side makes this a bank deposit or a bank payout. Its price
  // is read through USDC, which is what the bank partners settle in.
  const mode = nairaSwapMode({ pay: payToken, receive: receiveToken });
  const usdcMint = getUsdcMint();
  const { data: rates } = useDisplayRates();
  const ngnPerUsd = rates?.perUsd.NGN ?? 0;
  const nairaTyped = mode === "buy" ? Number(amount) || 0 : 0;
  const buyUsdcRaw = mode === "buy" ? usdcForNaira(nairaTyped, ngnPerUsd) : "0";

  const priced =
    mode === "buy"
      ? {
          inputMint: usdcMint,
          outputMint: receiveToken.mint,
          amountRaw: buyUsdcRaw,
          enabled: receiveToken.mint !== usdcMint && buyUsdcRaw !== "0",
        }
      : mode === "sell"
        ? {
            inputMint: payToken.mint,
            outputMint: usdcMint,
            amountRaw,
            enabled: payToken.mint !== usdcMint && amountRaw !== "0",
          }
        : {
            inputMint: payToken.mint,
            outputMint: receiveToken.mint,
            amountRaw,
            // Priced whether or not it can be afforded: what a trade is worth
            // is worth knowing before topping up to make it.
            enabled: amountRaw !== "0",
          };
  const { quote, isLoading, error } = useSwapQuote(priced);

  const { execute, isExecuting } = useExecuteSwap();

  const confirm = async () => {
    if (!quote) return;
    const usdPrice = tokens.find((t) => t.mint === payToken.mint)?.usdPrice;
    const outcome = await execute(
      quote,
      { pay: payToken, receive: receiveToken },
      undefined,
      {
        amount_bucket:
          usdPrice == null
            ? undefined
            : bucketAmount(Number(amount) * usdPrice),
      }
    );
    if (outcome.status === "canceled") return;
    if (outcome.status === "failed") {
      showToast(outcome.message);
      return;
    }
    // Home, where the balance is. The toast follows the swap from here.
    router.replace("/(tabs)");
  };

  const sellUsdcRaw =
    mode !== "sell"
      ? "0"
      : payToken.mint === usdcMint
        ? amountRaw
        : (quote?.outAmountRaw ?? "0");
  const sellNaira = nairaForUsdc(sellUsdcRaw, ngnPerUsd);

  let receiveDisplay = "0";
  let estimated = false;
  if (mode === "buy") {
    const out =
      receiveToken.mint === usdcMint
        ? buyUsdcRaw
        : (quote?.outAmountRaw ?? "0");
    if (out !== "0") {
      receiveDisplay = formatRawAmountShort(out, receiveToken.decimals);
      estimated = true;
    }
  } else if (mode === "sell") {
    if (sellNaira > 0) {
      receiveDisplay = sellNaira.toLocaleString("en-NG");
      estimated = true;
    }
  } else if (quote) {
    receiveDisplay = formatRawAmount(quote.outAmountRaw, receiveToken.decimals);
  }

  const overBalance = mode !== "buy" && amountRaw !== "0" && !withinBalance;
  const belowMinimum =
    (mode === "buy" && nairaTyped > 0 && nairaTyped < MIN_NAIRA) ||
    (mode === "sell" && sellNaira > 0 && sellNaira < MIN_PAYOUT_NAIRA);
  const canReview =
    mode === "buy"
      ? nairaTyped >= MIN_NAIRA && receiveDisplay !== "0"
      : mode === "sell"
        ? withinBalance && sellNaira >= MIN_PAYOUT_NAIRA
        : withinBalance && !!quote;
  // The button is where the eye goes to act, so it is where the reason it
  // cannot be pressed is written.
  const action = isExecuting
    ? "Confirming…"
    : overBalance
      ? `Not enough ${payToken.symbol}`
      : belowMinimum
        ? `From ₦${(mode === "buy" ? MIN_NAIRA : MIN_PAYOUT_NAIRA).toLocaleString("en-NG")}`
        : mode
          ? "Next"
          : "Swap";

  const next = () => {
    if (mode === "buy") {
      router.push({
        pathname: "/swap/fund",
        params: { naira: String(nairaTyped) },
      });
    } else if (mode === "sell") {
      router.push({
        pathname: "/swap/bank",
        params: { amountRaw, naira: receiveDisplay },
      });
    }
  };

  const press = (key: string) => {
    if (key === "⌫") {
      setAmount((a) => (a.length <= 1 ? "0" : a.slice(0, -1)));
      return;
    }
    // Naira deposits are whole naira.
    if (key === "." && (amount.includes(".") || mode === "buy")) return;
    setAmount((a) => (a === "0" && key !== "." ? key : a + key));
  };

  const picker = useRef<BottomSheetModal>(null);
  const [picking, setPicking] = useState<SwapSide>("pay");
  const choose = (side: SwapSide) => {
    setPicking(side);
    picker.current?.present();
  };

  return (
    <ScreenLayout>
      <View className="flex-row items-center justify-center py-2">
        <Typography variant="title1" weight="600">
          Swap
        </Typography>
      </View>

      <View className="flex-1 justify-end">
        <Typography variant="body" weight="600" className="mb-2">
          You pay
        </Typography>
        <View
          className="z-10 flex-row items-center justify-between"
          onLayout={(event) => {
            payRowY.value = event.nativeEvent.layout.y;
            setRowWidth(event.nativeEvent.layout.width);
          }}
        >
          <Amount
            value={mode === "buy" ? `₦${amount}` : amount}
            dimmed={amount === "0"}
            fadeFrom={rowWidth / 2}
            typing
          />
          <View className="max-w-[55%]">
            <Animated.View style={upperPillStyle}>
              <TokenPill
                token={sideToken(upperSide)}
                label={sideLabel(upperSide)}
                onPress={() => choose(upperSide)}
              />
            </Animated.View>
          </View>
        </View>
        <HapticPressable
          accessibilityRole="button"
          accessibilityElementsHidden={mode === "buy"}
          disabled={mode === "buy"}
          accessibilityLabel={`Pay with all of it, ${payBalance} ${payToken.symbol}`}
          feedback="selection"
          onPress={payEverything}
          hitSlop={10}
          className={cn(
            "mt-1 flex-row items-center gap-1 self-end",
            mode === "buy" && "opacity-0"
          )}
        >
          <Typography variant="body" weight="600">
            MAX
          </Typography>
          <Typography variant="body" className="text-foreground/30">
            {payBalance}
          </Typography>
        </HapticPressable>

        <View className="my-5 flex-row items-center gap-3">
          <View className="h-px flex-1 bg-foreground/10" />
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="Swap direction"
            feedback="selection"
            onPress={switchPair}
            hitSlop={12}
          >
            <Animated.View style={switchIconStyle}>
              <Ionicons
                name="swap-vertical"
                size={22}
                color={palette.foreground}
              />
            </Animated.View>
          </HapticPressable>
          <View className="h-px flex-1 bg-foreground/10" />
        </View>

        <Typography variant="body" weight="600" className="mb-2">
          You receive
        </Typography>
        <View
          className="z-10 flex-row items-center justify-between"
          onLayout={(event) => {
            receiveRowY.value = event.nativeEvent.layout.y;
          }}
        >
          <Amount
            value={
              receiveDisplay === "0"
                ? "0"
                : `${estimated ? "≈ " : ""}${mode === "sell" ? "₦" : ""}${receiveDisplay}`
            }
            dimmed={receiveDisplay === "0"}
            fadeFrom={rowWidth / 2}
          />
          <View className="max-w-[55%]">
            <Animated.View style={lowerPillStyle}>
              <TokenPill
                token={sideToken(lowerSide)}
                label={sideLabel(lowerSide)}
                onPress={() => choose(lowerSide)}
              />
            </Animated.View>
          </View>
        </View>

        <View className="mt-1 h-5 justify-center">
          {error ? (
            <Typography variant="body" className="text-destructive">
              {error}
            </Typography>
          ) : isLoading ? (
            <Typography variant="body" className="text-foreground/30">
              Finding the best price…
            </Typography>
          ) : mode === "buy" && receiveDisplay !== "0" ? (
            <Typography variant="body" className="text-foreground/30">
              {receiveToken.mint === usdcMint
                ? "At today's rate"
                : "Final amount may differ slightly"}
            </Typography>
          ) : mode === "sell" && receiveDisplay !== "0" ? (
            <Typography variant="body" className="text-foreground/30">
              Paid to a Nigerian bank account
            </Typography>
          ) : quote && !mode ? (
            <Typography variant="body" className="text-foreground/30">
              At least{" "}
              {formatRawAmount(quote.minOutAmountRaw, receiveToken.decimals)}{" "}
              {receiveToken.symbol}
              {quote.venue ? ` · via ${quote.venue}` : ""}
            </Typography>
          ) : null}
        </View>
      </View>

      <View className="mt-6 flex-row flex-wrap">
        {KEYS.map((key) =>
          key === "." && mode === "buy" ? (
            <View key={key} className="w-1/3" />
          ) : (
            <HapticPressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={key === "⌫" ? "Delete" : key}
              onPress={() => press(key)}
              feedback="key"
              scaleOnPress={false}
              className="w-1/3 items-center py-4"
            >
              <Typography weight="500" className="text-[26px]">
                {key}
              </Typography>
            </HapticPressable>
          )
        )}
      </View>

      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={mode ? "Next" : "Confirm swap"}
        disabled={!canReview || isExecuting}
        onPress={mode ? next : confirm}
        className={cn(
          "mb-2 mt-4 items-center rounded-full py-5",
          canReview && !isExecuting ? "bg-primary" : "bg-primary/40"
        )}
      >
        <Typography
          variant="title2"
          weight="600"
          className="text-primary-foreground"
        >
          {action}
        </Typography>
      </HapticPressable>

      <View className="absolute left-5 top-[16px]">
        <GlassButton
          radius={999}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={() => router.back()}
          className="size-11 items-center justify-center rounded-full"
          fallbackClassName=""
        >
          <Ionicons name="chevron-back" size={22} color={palette.foreground} />
        </GlassButton>
      </View>
      <TokenPickerSheet ref={picker} side={picking} />
    </ScreenLayout>
  );
}

/**
 * An amount on one side of the swap.
 *
 * It keeps its size however long it gets. A long one thins out gradually:
 * solid up to the middle of the row, where the switch control sits, and from
 * there fading steadily into the background until nothing is left by the
 * time it would reach the token pill. A short fade would read as the number
 * being cut off; a long one reads as it trailing away.
 */
function Amount({
  value,
  dimmed,
  fadeFrom,
  typing = false,
}: {
  value: string;
  dimmed: boolean;
  /** The side the keypad writes to, marked with a caret. */
  typing?: boolean;
  /** Where the fade begins, in points from the left of the row. */
  fadeFrom: number;
}) {
  const palette = usePalette();

  return (
    <View className="mr-3 flex-1 flex-row items-center overflow-hidden">
      <Typography
        weight="500"
        numberOfLines={1}
        ellipsizeMode="clip"
        className={cn(
          "shrink text-[44px] tracking-[-1.2px]",
          dimmed ? "text-foreground/25" : "text-foreground"
        )}
      >
        {value}
      </Typography>
      {typing ? <Caret /> : null}
      {fadeFrom > 0 ? (
        <View
          pointerEvents="none"
          className="absolute bottom-0 right-0 top-0"
          // MEASURED-LAYOUT: the fade starts at the middle of the row.
          style={{ left: fadeFrom }}
        >
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id="amount-fade" x1="0" y1="0" x2="1" y2="0">
                <Stop
                  offset="0"
                  stopColor={palette.background}
                  stopOpacity="0"
                />
                <Stop
                  offset="0.9"
                  stopColor={palette.background}
                  stopOpacity="1"
                />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#amount-fade)" />
          </Svg>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The blinking bar a text field shows where typing lands. The keypad here is
 * the app's own and there is no field to focus, so nothing else says which of
 * the two amounts it writes to.
 */
function Caret() {
  const reduceMotion = useReducedMotion();
  const shown = useSharedValue(1);

  useEffect(() => {
    if (reduceMotion) return;
    shown.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 520 }),
        withTiming(0, { duration: 120 }),
        withTiming(0, { duration: 400 }),
        withTiming(1, { duration: 120 })
      ),
      -1
    );
  }, [reduceMotion, shown]);

  const blink = useAnimatedStyle(() => ({ opacity: shown.value }));

  return (
    <Animated.View style={blink}>
      <View className="ml-1 h-10 w-[2px] rounded-full bg-foreground" />
    </Animated.View>
  );
}

function TokenPill({
  token,
  label,
  onPress,
}: {
  token: SwapToken;
  label: string;
  onPress: () => void;
}) {
  const palette = usePalette();

  return (
    <HapticPressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${token.symbol}`}
      feedback="selection"
      onPress={onPress}
      className="flex-row items-center gap-2 rounded-full bg-foreground/[0.04] py-2 pl-2 pr-3"
    >
      <TokenMark
        mint={token.mint}
        label={token.symbol}
        iconUrl={token.iconUrl}
        size={28}
      />
      <Typography
        variant="title2"
        weight="600"
        numberOfLines={1}
        className="shrink"
      >
        {token.symbol}
      </Typography>
      <Ionicons name="chevron-forward" size={16} color={palette.fg(0.3)} />
    </HapticPressable>
  );
}
