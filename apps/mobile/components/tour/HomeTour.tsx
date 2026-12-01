import React, { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Dimensions,
  View,
  useWindowDimensions,
} from "react-native";
import Animated, {
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { usePathname } from "expo-router";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { PillButton } from "@/components/ui/kit";
import { Rise } from "@/components/ui/motion";
import { EASE_OUT, SHEET } from "@/components/ui/motion/tokens";
import { useAuth } from "@/contexts/AuthContext";
import { useAccountSetupStatus } from "@/hooks/useAccountSetupStatus";
import { useFeature } from "@/hooks/useFeature";
import { guideSeen, markGuideSeen } from "@/utils/guides";

import {
  measureInWindow,
  measureTourTargets,
  onHomeTourRequest,
  resetTourScroll,
  takeHomeTourRequest,
  type TourRect,
  type TourTargetId,
} from "./targets";

const AnimatedPath = Animated.createAnimatedComponent(Path);

const HOME = "/";
/**
 * Home's other one-time prompts (the invite question, finishing an Account)
 * open within a second or so of landing. The tour waits them out and starts
 * only if Home is still what the Consumer is looking at.
 */
const SETTLE_MS = 1800;
/** A tour asked for from Settings only waits for the tab change to finish. */
const REPLAY_SETTLE_MS = 450;
const PAD = 8;
const GAP = 14;
const MOVE_MS = 380;

interface TourStop {
  targets: TourTargetId[];
  title: string;
  body: string;
  /** Corner radius of the lit area; omitted for a pill as tall as the target. */
  radius?: number;
}

interface PlacedStop extends TourStop {
  hole: TourRect;
}

function stopsFor(swapEnabled: boolean): TourStop[] {
  return [
    {
      targets: ["balance"],
      title: "Your money",
      body: "Everything you hold, in dollars. Tap it to see what it is made of.",
      radius: 20,
    },
    {
      targets: ["add-money"],
      title: "Add money",
      body: "Put money in from a bank account or from another wallet.",
    },
    swapEnabled
      ? {
          targets: ["send", "swap"],
          title: "Send and Swap",
          body: "Send pays a person or a bank account. Swap changes one asset into another.",
        }
      : {
          targets: ["send"],
          title: "Send",
          body: "Pay a person or a bank account.",
        },
    {
      targets: ["actions"],
      title: "Everything in one place",
      body: swapEnabled
        ? "The plus button opens Receive, Send, Swap and Earn."
        : "The plus button opens Receive, Send and Earn.",
    },
  ];
}

/**
 * A short walk around Home for someone who has just signed up: each stop
 * lights one real control and says what it does. Shown once per install.
 */
export function HomeTour() {
  const pathname = usePathname();
  const { isAuthenticated, needsContactEmail, sessionTier } = useAuth();
  const { data: setup } = useAccountSetupStatus();
  const swapEnabled = useFeature("swap");
  const [stops, setStops] = useState<PlacedStop[] | null>(null);
  const [step, setStep] = useState(0);
  const root = useRef<View>(null);
  const [replay, setReplay] = useState(takeHomeTourRequest);

  useEffect(
    () => onHomeTourRequest(() => setReplay(takeHomeTourRequest() || true)),
    []
  );

  const ready =
    pathname === HOME &&
    isAuthenticated === true &&
    !needsContactEmail &&
    sessionTier === "full" &&
    setup?.finished === true;

  useEffect(() => {
    const due = ready || (replay && pathname === HOME);
    if (!due || stops) return;
    let cancelled = false;
    const timer = setTimeout(
      async () => {
        if (!replay && (await guideSeen("home-tour"))) return;
        await resetTourScroll();
        const origin = (await measureInWindow(root.current)) ?? { x: 0, y: 0 };
        const viewport = Dimensions.get("window");
        const placed: PlacedStop[] = [];
        for (const stop of stopsFor(swapEnabled)) {
          const rect = await measureTourTargets(stop.targets);
          // A control that is still off screen is skipped, not pointed at.
          const onScreen =
            rect !== null &&
            rect.y >= 0 &&
            rect.y + rect.height <= viewport.height;
          if (rect && onScreen) {
            placed.push({
              ...stop,
              hole: {
                x: rect.x - origin.x - PAD,
                y: rect.y - origin.y - PAD,
                width: rect.width + PAD * 2,
                height: rect.height + PAD * 2,
              },
            });
          }
        }
        if (cancelled || placed.length === 0) return;
        await markGuideSeen("home-tour");
        setReplay(false);
        setStep(0);
        setStops(placed);
      },
      replay ? REPLAY_SETTLE_MS : SETTLE_MS
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ready, replay, pathname, stops, swapEnabled]);

  // Leaving Home by any route ends the tour rather than pointing at nothing.
  useEffect(() => {
    if (pathname !== HOME) setStops(null);
  }, [pathname]);

  return (
    <View
      ref={root}
      collapsable={false}
      pointerEvents={stops ? "auto" : "none"}
      className="absolute inset-0 z-[10]"
    >
      {stops ? (
        <Spotlight
          stops={stops}
          step={step}
          onNext={() =>
            step === stops.length - 1 ? setStops(null) : setStep(step + 1)
          }
          onSkip={() => setStops(null)}
        />
      ) : null}
    </View>
  );
}

function Spotlight({
  stops,
  step,
  onNext,
  onSkip,
}: {
  stops: PlacedStop[];
  step: number;
  onNext: () => void;
  onSkip: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const stop = stops[step];
  const { hole } = stop;
  const radius = Math.min(stop.radius ?? hole.height / 2, hole.height / 2);

  const x = useSharedValue(hole.x);
  const y = useSharedValue(hole.y);
  const w = useSharedValue(hole.width);
  const h = useSharedValue(hole.height);
  const r = useSharedValue(radius);
  const shade = useSharedValue(0);

  useEffect(() => {
    shade.value = withTiming(1, { duration: SHEET.backdropInMs });
  }, [shade]);

  useEffect(() => {
    const move = { duration: MOVE_MS, easing: EASE_OUT };
    x.value = withTiming(hole.x, move);
    y.value = withTiming(hole.y, move);
    w.value = withTiming(hole.width, move);
    h.value = withTiming(hole.height, move);
    r.value = withTiming(radius, move);
  }, [hole, radius, x, y, w, h, r]);

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${stop.title}. ${stop.body}`);
  }, [stop]);

  // The whole screen with the lit area cut out of it, as one even-odd path.
  const dim = useAnimatedProps(() => {
    const left = x.value;
    const top = y.value;
    const right = left + w.value;
    const bottom = top + h.value;
    const c = r.value;
    return {
      d:
        `M0 0H${width}V${height}H0Z` +
        `M${left + c} ${top}H${right - c}A${c} ${c} 0 0 1 ${right} ${top + c}` +
        `V${bottom - c}A${c} ${c} 0 0 1 ${right - c} ${bottom}` +
        `H${left + c}A${c} ${c} 0 0 1 ${left} ${bottom - c}` +
        `V${top + c}A${c} ${c} 0 0 1 ${left + c} ${top}Z`,
    };
  });
  const shadeStyle = useAnimatedStyle(() => ({ opacity: shade.value }));

  const below = hole.y + hole.height / 2 < height / 2;
  const lastStop = step === stops.length - 1;

  return (
    <View className="flex-1" accessibilityViewIsModal>
      {/* REANIMATED-EXCEPTION */}
      <Animated.View style={[FILL, shadeStyle]}>
        <Svg width={width} height={height}>
          <AnimatedPath
            animatedProps={dim}
            fill="#000000"
            fillOpacity={0.62}
            fillRule="evenodd"
          />
        </Svg>
      </Animated.View>

      <Rise
        key={step}
        // MEASURED-LAYOUT (the card sits against the lit control)
        style={[
          CARD_FRAME,
          below
            ? { top: hole.y + hole.height + GAP }
            : { bottom: height - hole.y + GAP },
        ]}
      >
        <View className="rounded-[24px] bg-card p-5">
          <Typography
            accessibilityRole="header"
            weight="700"
            className="text-[19px] leading-[24px] tracking-[-0.3px] text-ink"
          >
            {stop.title}
          </Typography>
          <Typography
            weight="500"
            className="mt-1.5 text-[14px] leading-[20px] text-foreground/55"
          >
            {stop.body}
          </Typography>
          <View className="mt-4 flex-row items-center">
            <Typography
              weight="600"
              className="flex-1 text-[13px] text-foreground/50"
            >
              {step + 1} of {stops.length}
            </Typography>
            {lastStop ? null : (
              <HapticPressable
                accessibilityRole="button"
                accessibilityLabel="Skip the tour"
                onPress={onSkip}
                hitSlop={8}
                className="h-11 justify-center px-4"
              >
                <Typography
                  weight="600"
                  className="text-[13px] text-foreground/60"
                >
                  Skip
                </Typography>
              </HapticPressable>
            )}
            <PillButton
              size="sm"
              title={lastStop ? "Done" : "Next"}
              onPress={onNext}
            />
          </View>
        </View>
      </Rise>
    </View>
  );
}

const FILL = {
  position: "absolute",
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
} as const;
const CARD_FRAME = { position: "absolute", left: 20, right: 20 } as const;
