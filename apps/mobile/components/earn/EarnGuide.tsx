import React, { useEffect, useRef, useState } from "react";
import {
  Image,
  Modal,
  Platform,
  ScrollView,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";

import { GlassButton } from "@/components/ui/atoms/Glass";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import {
  Illustration,
  type IllustrationName,
} from "@/components/ui/feature/Illustration";
import { PillButton } from "@/components/ui/kit";
import { Slider } from "@expo/ui/community/slider";
import { ProjectionChart } from "@/components/earn/EarnFlow";
import { RollingText } from "@/components/ui/motion";
import { formatEarnMoney, projectedValue } from "@/utils/earnProjection";
import { POP } from "@/components/ui/motion/tokens";
import { EARN_PRODUCTS } from "@/hooks/useEarn";
import { usePalette } from "@/hooks/usePalette";
import { formatMoney } from "@/utils/balances";
import { cn } from "@/utils/cn";

interface GuidePage {
  title: string;
  body: string;
}

const PAGES: GuidePage[] = [
  {
    title: "Put your dollars to work",
    body: "Money sitting in your balance earns nothing. Put it in Earn and it is lent out, and you are paid interest on it.",
  },
  {
    title: "Who pays you",
    body: "Kamino and Jupiter Lend are lending markets. People borrow there and pay interest. That interest comes to you.",
  },
  {
    title: "What you could earn",
    body: "When you deposit, slide to choose how much goes in. Drag the chart to see what it could grow to over time. Rates move up and down.",
  },
  {
    title: "Take it out any time",
    body: "There is no lock-up. Withdraw to your balance whenever you like, along with what you earned.",
  },
  {
    title: "Know the risk",
    body: "Earn is not a bank deposit. The lending markets run on code, and money in them could be lost. Only put in what you are comfortable with.",
  },
];

/** Shown when no live rate has loaded, and labelled as an example. */
const EXAMPLE_APY = 4;

/**
 * Earn explained in five swipes, for someone who has never lent money
 * on-chain. Opens by itself on the first visit and from the help button after.
 */
export function EarnGuide({
  visible,
  firstVisit,
  apy,
  canDeposit,
  onClose,
  onDismissed,
}: {
  visible: boolean;
  /** The first visit can be skipped; a guide that was asked for is closed. */
  firstVisit: boolean;
  /** Today's best rate in percent, or 0 while none has loaded. */
  apy: number;
  canDeposit: boolean;
  onClose: (startEarning: boolean) => void;
  /** iOS only: a second modal opened before this one has left is dropped. */
  onDismissed?: () => void;
}) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const palette = usePalette();
  const pager = useRef<ScrollView>(null);
  const [index, setIndex] = useState(0);
  const last = index === PAGES.length - 1;

  useEffect(() => {
    if (visible) setIndex(0);
  }, [visible]);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.round(event.nativeEvent.contentOffset.x / width);
    if (next !== index && next >= 0 && next < PAGES.length) setIndex(next);
  };

  const goTo = (page: number) => {
    pager.current?.scrollTo({ x: page * width, animated: true });
    // Android reports no scroll events for a programmatic scroll until it
    // settles; the bar should move with the press.
    if (Platform.OS === "android") setIndex(page);
  };

  const leaveLabel =
    last && canDeposit ? "Not now" : firstVisit ? "Skip" : "Close";

  return (
    <Modal
      visible={visible}
      animationType="slide"
      statusBarTranslucent
      onRequestClose={() => onClose(false)}
      onDismiss={onDismissed}
    >
      <StatusBar style="auto" />
      <View
        className="flex-1 bg-background"
        // MEASURED-LAYOUT (safe-area inset)
        style={{ paddingTop: insets.top + 12 }}
      >
        <View
          className="flex-row gap-1.5 px-5"
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={`Page ${index + 1} of ${PAGES.length}`}
        >
          {PAGES.map((page, i) => (
            <View
              key={page.title}
              className={cn(
                "h-1 flex-1 rounded-full",
                i <= index ? "bg-foreground" : "bg-foreground/10"
              )}
            />
          ))}
        </View>

        <ScrollView
          ref={pager}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={16}
          onScroll={onScroll}
          className="flex-1"
        >
          {PAGES.map((page, i) => (
            <View
              key={page.title}
              className="flex-1 px-5 pt-8"
              // MEASURED-LAYOUT (one page per screen width)
              style={{ width }}
            >
              <Typography
                accessibilityRole="header"
                className="text-[34px] uppercase leading-[33px] tracking-[-1px] text-ink"
                // The wordmark face has no Typography weight.
                style={{ fontFamily: "Montserrat_900Black" }}
              >
                {page.title}
              </Typography>
              <Typography
                weight="500"
                className="mt-3 text-[15px] leading-[22px] text-foreground/55"
              >
                {page.body}
              </Typography>
              <View className="mb-2 mt-6 flex-1 items-center justify-center overflow-hidden rounded-[28px] bg-muted">
                <PageVisual
                  page={i}
                  active={visible && i === index}
                  apy={apy}
                />
              </View>
            </View>
          ))}
        </ScrollView>

        <View
          className="gap-1 px-5 pt-3"
          // MEASURED-LAYOUT (safe-area inset)
          style={{ paddingBottom: insets.bottom + 8 }}
        >
          <View className="flex-row gap-2">
            {index > 0 ? (
              <GlassButton
                radius={999}
                accessibilityRole="button"
                accessibilityLabel="Previous page"
                onPress={() => goTo(index - 1)}
                className="h-14 w-14 items-center justify-center rounded-full"
                fallbackClassName="bg-foreground/5"
              >
                <Ionicons
                  name="chevron-back"
                  size={22}
                  color={palette.foreground}
                />
              </GlassButton>
            ) : null}
            <PillButton
              className="flex-1"
              title={
                last ? (canDeposit ? "Start earning" : "Got it") : "Continue"
              }
              onPress={() => {
                if (last) return onClose(canDeposit);
                goTo(index + 1);
              }}
            />
          </View>
          {last && !canDeposit ? (
            <View className="h-11" />
          ) : (
            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel={leaveLabel}
              onPress={() => onClose(false)}
              className="h-11 items-center justify-center"
            >
              <Typography
                weight="600"
                className="text-[14px] text-foreground/60"
              >
                {leaveLabel}
              </Typography>
            </HapticPressable>
          )}
        </View>
      </View>
    </Modal>
  );
}

function PageVisual({
  page,
  active,
  apy,
}: {
  page: number;
  active: boolean;
  apy: number;
}) {
  switch (page) {
    case 0:
      return <ArtStage name="grow" active={active} />;
    case 1:
      return (
        <ArtStage name="lend" active={active}>
          <View className="flex-row gap-2">
            {EARN_PRODUCTS.map((product) => (
              <View
                key={product.id}
                className="flex-row items-center gap-2 rounded-full bg-card py-1.5 pl-1.5 pr-3.5"
              >
                {product.icon ? (
                  <Image
                    source={product.icon}
                    className="size-6 rounded-full"
                  />
                ) : null}
                <Typography weight="600" className="text-[13px] text-ink">
                  {product.provider}
                </Typography>
              </View>
            ))}
          </View>
        </ArtStage>
      );
    case 2:
      return <DepositDemo active={active} apy={apy} />;
    case 3:
      return <WithdrawDemo active={active} />;
    default:
      return <ArtStage name="risk" active={active} />;
  }
}

/** Arrives when `active` turns true and resets when it turns false. */
function useArrival(active: boolean, delay = 0): SharedValue<number> {
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = active
      ? withDelay(
          delay,
          reduceMotion
            ? withTiming(1, { duration: 200 })
            : withSpring(1, POP.spring)
        )
      : withTiming(0, { duration: 160 });
  }, [active, delay, progress, reduceMotion]);
  return progress;
}

/** An illustration that springs in with its page, then idles on a slow float. */
function ArtStage({
  name,
  active,
  children,
}: {
  name: IllustrationName;
  active: boolean;
  children?: React.ReactNode;
}) {
  const { width, height } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const arrival = useArrival(active);
  const caption = useArrival(active, 140);
  const float = useSharedValue(0);
  const size = Math.min(width * 0.62, height * 0.3);

  useEffect(() => {
    float.value =
      active && !reduceMotion
        ? withRepeat(withTiming(1, { duration: 2600 }), -1, true)
        : withTiming(0, { duration: 200 });
  }, [active, float, reduceMotion]);

  const artStyle = useAnimatedStyle(() => ({
    opacity: arrival.value,
    transform: [
      { scale: 0.82 + 0.18 * arrival.value },
      { translateY: (float.value - 0.5) * 10 },
    ],
  }));
  const captionStyle = useAnimatedStyle(() => ({
    opacity: caption.value,
    transform: [{ translateY: (1 - caption.value) * 10 }],
  }));

  return (
    <View className="items-center gap-5">
      {/* REANIMATED-EXCEPTION */}
      <Animated.View style={artStyle}>
        <Illustration name={name} size={size} />
      </Animated.View>
      {children ? (
        // REANIMATED-EXCEPTION
        <Animated.View style={captionStyle}>{children}</Animated.View>
      ) : null}
    </View>
  );
}

/** A made-up balance, so the slider has something to choose from. */
const DEMO_AVAILABLE = 5000;
/** Width of the system slider's thumb, which the touch mark rides on. */
const THUMB = 38;
const TOUCH = 40;

interface DemoMove {
  from: number;
  to: number;
  control: "amount" | "years";
  start: number;
  end: number;
}

/**
 * The deposit screen operated by an invisible hand: put some in, look further
 * ahead, put more in, come back. Times are milliseconds into the loop.
 */
const DEMO_SCRIPT: DemoMove[] = [
  { control: "amount", from: 0, to: 1000, start: 600, end: 1900 },
  { control: "years", from: 10, to: 25, start: 2600, end: 3900 },
  { control: "amount", from: 1000, to: 3500, start: 4600, end: 5900 },
  { control: "years", from: 25, to: 10, start: 6600, end: 7700 },
  { control: "amount", from: 3500, to: 0, start: 8500, end: 9500 },
];
const DEMO_LOOP_MS = 10000;
const DEMO_REST = { amount: 1000, years: 10, touching: null } as const;

interface DemoFrame {
  amount: number;
  years: number;
  touching: "amount" | "years" | null;
}

function demoFrame(elapsed: number): DemoFrame {
  const frame: DemoFrame = { amount: 0, years: 10, touching: null };
  for (const move of DEMO_SCRIPT) {
    if (elapsed < move.start) break;
    const t = Math.min(1, (elapsed - move.start) / (move.end - move.start));
    const eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    frame[move.control] = move.from + (move.to - move.from) * eased;
    // The touch lands a beat before the move and lifts a beat after.
    if (elapsed < move.end + 180) frame.touching = move.control;
  }
  for (const move of DEMO_SCRIPT) {
    if (elapsed >= move.start - 180 && elapsed < move.start) {
      frame.touching = move.control;
    }
  }
  return {
    amount: Math.round(frame.amount / 10) * 10,
    years: Math.round(frame.years),
    touching: frame.touching,
  };
}

/**
 * The deposit screen in miniature, playing by itself with pretend money: the
 * same chart, slider and labels, so the real one is familiar on arrival.
 * Nothing here is for the reader to operate.
 */
function DepositDemo({ active, apy }: { active: boolean; apy: number }) {
  const palette = usePalette();
  const reduceMotion = useReducedMotion();
  const live = apy > 0;
  const rate = (live ? apy : EXAMPLE_APY) / 100;
  const [frame, setFrame] = useState<DemoFrame>(DEMO_REST);
  const [slider, setSlider] = useState(0);
  const [chart, setChart] = useState({ width: 0, height: 0, top: 0 });

  useEffect(() => {
    if (!active || reduceMotion) {
      setFrame(DEMO_REST);
      return;
    }
    let handle = 0;
    const started = Date.now();
    const tick = () => {
      const next = demoFrame((Date.now() - started) % DEMO_LOOP_MS);
      setFrame((current) =>
        current.amount === next.amount &&
        current.years === next.years &&
        current.touching === next.touching
          ? current
          : next
      );
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [active, reduceMotion]);

  const { amount, years, touching } = frame;
  const value = projectedValue(amount, rate, years);

  // Where ProjectionChart draws its marker, in this view's own points.
  const principal = Math.max(amount, 1);
  const ceiling = projectedValue(principal, rate, 30);
  const floor = principal * 0.6;
  const markerX = ((8 + (years / 30) * 284) / 300) * chart.width;
  const markerY =
    chart.top +
    ((280 -
      (260 * (projectedValue(principal, rate, years) - floor)) /
        Math.max(ceiling - floor, 1e-9)) /
      300) *
      chart.height;
  const thumbX =
    THUMB / 2 + (amount / DEMO_AVAILABLE) * Math.max(slider - THUMB, 0);

  return (
    <View
      pointerEvents="none"
      className="w-full flex-1 px-5 pb-4 pt-6"
      accessible
      accessibilityRole="image"
      accessibilityLabel="A demonstration of the deposit screen. A slider chooses how much to put in, and dragging the chart shows what it could grow to over more years."
    >
      <View className="items-center">
        <Typography variant="caption" className="text-foreground/50">
          {live
            ? `Start earning ${(rate * 100).toFixed(2)}%`
            : `For example, at ${(rate * 100).toFixed(2)}%`}
        </Typography>
        <Typography variant="h4" weight="700" className="mt-1">
          {formatEarnMoney(value)}
        </Typography>
        <Typography variant="caption" className="mt-0.5 text-foreground/50">
          Estimated value in {years} {years === 1 ? "year" : "years"}
        </Typography>
      </View>

      <View
        className="mt-4 min-h-[72px] flex-1"
        onLayout={({ nativeEvent: { layout } }) =>
          setChart({
            width: layout.width,
            height: layout.height,
            top: layout.y,
          })
        }
      >
        <ProjectionChart
          apy={rate}
          amount={amount}
          years={years}
          onYears={() => undefined}
        />
      </View>
      <TouchMark shown={touching === "years"} x={20 + markerX} y={markerY} />

      <View className="mt-3 items-center">
        <Typography variant="caption" className="text-foreground/50">
          Initial deposit
        </Typography>
        <Typography variant="title1" weight="600" className="mt-0.5">
          {formatEarnMoney(amount)}
        </Typography>
      </View>
      <View
        className="justify-center"
        onLayout={({ nativeEvent: { layout } }) => setSlider(layout.width)}
      >
        <Slider
          value={amount}
          minimumValue={0}
          maximumValue={DEMO_AVAILABLE}
          step={10}
          minimumTrackTintColor={palette.primary}
          maximumTrackTintColor={palette.fg(0.1)}
        />
        <TouchMark shown={touching === "amount"} x={thumbX} centered />
      </View>
      <Typography
        variant="caption"
        className="mt-1 text-center text-foreground/50"
      >
        {formatEarnMoney(DEMO_AVAILABLE)} example balance · Returns vary
      </Typography>
    </View>
  );
}

/** The fingertip of whoever is operating the demo. */
function TouchMark({
  shown,
  x,
  y,
  centered = false,
}: {
  shown: boolean;
  x: number;
  y?: number;
  /** Vertically centred in its parent, for a control it sits on. */
  centered?: boolean;
}) {
  const press = useSharedValue(0);
  useEffect(() => {
    press.value = withTiming(shown ? 1 : 0, { duration: shown ? 140 : 220 });
  }, [press, shown]);
  const style = useAnimatedStyle(() => ({
    opacity: press.value,
    transform: [{ scale: 1.35 - 0.35 * press.value }],
  }));
  return (
    <View
      pointerEvents="none"
      className={cn("absolute", centered && "top-0 h-full justify-center")}
      // MEASURED-LAYOUT (follows the control it is touching)
      style={{
        left: x - TOUCH / 2,
        top: centered ? undefined : (y ?? 0) - TOUCH / 2,
      }}
    >
      {/* REANIMATED-EXCEPTION */}
      <Animated.View style={style}>
        <View className="size-10 rounded-full border border-foreground/25 bg-foreground/15" />
      </Animated.View>
    </View>
  );
}

const DEMO_DEPOSIT = 1000;
const DEMO_EARNED = 35.9;

/** A pretend withdrawal the reader can run: Earn empties, the balance fills. */
function WithdrawDemo({ active }: { active: boolean }) {
  const palette = usePalette();
  const [out, setOut] = useState(false);

  // Plays once for a reader who does not tap, a beat after the page lands.
  useEffect(() => {
    if (!active) {
      setOut(false);
      return;
    }
    const timer = setTimeout(() => setOut(true), 1100);
    return () => clearTimeout(timer);
  }, [active]);

  const total = DEMO_DEPOSIT + DEMO_EARNED;

  return (
    <View className="w-full items-center px-5">
      <View className="w-full gap-2">
        <DemoRow
          label="Earn"
          amount={out ? 0 : total}
          icon={
            <Image
              source={require("@/assets/icons/earn.png")}
              className="size-9 rounded-xl"
            />
          }
        />
        <View className="items-center">
          <Ionicons name="arrow-down" size={18} color={palette.fg(0.3)} />
        </View>
        <DemoRow
          label="Your balance"
          amount={out ? total : 0}
          icon={
            <View className="size-9 items-center justify-center rounded-xl bg-primary">
              <Ionicons
                name="wallet"
                size={18}
                color={palette.primaryForeground}
              />
            </View>
          }
        />
      </View>

      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={out ? "Put it back in Earn" : "Try a withdrawal"}
        onPress={() => setOut((value) => !value)}
        className={cn(
          "mt-5 h-10 flex-row items-center justify-center gap-1.5 rounded-full px-4",
          out ? "bg-success/15" : "bg-primary"
        )}
      >
        {out ? (
          <Ionicons name="checkmark-circle" size={16} color={palette.success} />
        ) : null}
        <Typography
          weight="600"
          className={cn(
            "text-[14px]",
            out ? "text-success" : "text-primary-foreground"
          )}
        >
          {out ? "Back in your balance" : "Withdraw"}
        </Typography>
      </HapticPressable>
    </View>
  );
}

function DemoRow({
  label,
  amount,
  icon,
}: {
  label: string;
  amount: number;
  icon: React.ReactNode;
}) {
  return (
    <View className="flex-row items-center gap-3 rounded-[20px] bg-card px-4 py-3.5">
      {icon}
      <Typography weight="600" className="flex-1 text-[15px] text-ink">
        {label}
      </Typography>
      <RollingText
        text={`$${formatMoney(amount)}`}
        weight="600"
        className={cn(
          "text-[15px]",
          amount > 0 ? "text-ink" : "text-foreground/30"
        )}
      />
    </View>
  );
}
