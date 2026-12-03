import React, { useEffect, useState } from "react";
import { View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedProps,
  useReducedMotion,
  useSharedValue,
  type SharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Defs,
  FeGaussianBlur,
  Filter,
  G,
  Rect,
  type RectProps,
} from "react-native-svg";

const AnimatedRect = Animated.createAnimatedComponent(Rect);

/** How far outside the control's edge the light runs. */
const GAP = 1.5;
/** Room around that line for the glow to fall off in. */
const BLEED = 9;
const LAP_MS = 3200;

/**
 * The light is a comet: stretches of the outline that all end at the same
 * point, so they pile up towards the head and thin out behind it. Blurred, the
 * pile reads as one glow that is brightest where it leads.
 */
const STRETCHES = [0.62, 0.5, 0.38, 0.27, 0.17, 0.09, 0.05];
const BLUR = 2;
/** The sharp line inside the glow, which is what keeps it looking fine. */
const CORE = [0.3, 0.18, 0.08];

/**
 * A glow that travels round the edge of a pill-shaped control, for the one
 * thing on a screen worth pointing at. It sits behind the control, draws no
 * fill and never takes a touch.
 */
export function AttentionRing({
  active,
  color,
  children,
}: {
  active: boolean;
  /** The colour of the feature being pointed at, so the glow belongs to it. */
  color: string;
  children: React.ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const lap = useSharedValue(0);

  const lineWidth = size.width + GAP * 2;
  const lineHeight = size.height + GAP * 2;
  const perimeter = 2 * (lineWidth - lineHeight) + Math.PI * lineHeight;
  const running = active && !reduceMotion && size.width > 0;

  useEffect(() => {
    if (!running) {
      cancelAnimation(lap);
      return;
    }
    lap.value = 0;
    lap.value = withRepeat(
      withTiming(1, { duration: LAP_MS, easing: Easing.linear }),
      -1
    );
    return () => cancelAnimation(lap);
  }, [lap, running]);

  const line = {
    x: BLEED,
    y: BLEED,
    width: lineWidth,
    height: lineHeight,
    rx: lineHeight / 2,
    fill: "none",
    stroke: color,
    strokeLinecap: "round",
  } as const;

  return (
    <View
      onLayout={({ nativeEvent: { layout } }) =>
        setSize({ width: layout.width, height: layout.height })
      }
    >
      {active && size.width > 0 ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="absolute"
          // MEASURED-LAYOUT (hugs the control it wraps)
          style={{
            left: -(GAP + BLEED),
            top: -(GAP + BLEED),
            width: lineWidth + BLEED * 2,
            height: lineHeight + BLEED * 2,
          }}
        >
          <Svg width={lineWidth + BLEED * 2} height={lineHeight + BLEED * 2}>
            <Defs>
              <Filter
                id="attention-glow"
                x="-20%"
                y="-60%"
                width="140%"
                height="220%"
              >
                <FeGaussianBlur stdDeviation={BLUR} />
              </Filter>
            </Defs>
            {reduceMotion ? (
              <>
                <G filter="url(#attention-glow)">
                  <Rect {...line} strokeWidth={2.5} strokeOpacity={0.45} />
                </G>
                <Rect {...line} strokeWidth={1} strokeOpacity={0.6} />
              </>
            ) : (
              <>
                <G filter="url(#attention-glow)">
                  {STRETCHES.map((share) => (
                    <Stretch
                      key={share}
                      lap={lap}
                      share={share}
                      perimeter={perimeter}
                      line={line}
                      strokeWidth={2.5}
                      strokeOpacity={0.3}
                    />
                  ))}
                </G>
                {CORE.map((share) => (
                  <Stretch
                    key={share}
                    lap={lap}
                    share={share}
                    perimeter={perimeter}
                    line={line}
                    strokeWidth={1}
                    strokeOpacity={0.4}
                  />
                ))}
              </>
            )}
          </Svg>
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** One stretch of the outline, ending wherever the lap has reached. */
function Stretch({
  lap,
  share,
  perimeter,
  line,
  strokeWidth,
  strokeOpacity,
}: {
  lap: SharedValue<number>;
  share: number;
  perimeter: number;
  line: RectProps;
  strokeWidth: number;
  strokeOpacity: number;
}) {
  const travel = useAnimatedProps(() => ({
    strokeDashoffset: (share - lap.value) * perimeter,
  }));
  return (
    <AnimatedRect
      {...line}
      animatedProps={travel}
      strokeWidth={strokeWidth}
      strokeOpacity={strokeOpacity}
      strokeDasharray={[perimeter * share, perimeter * (1 - share)]}
    />
  );
}
