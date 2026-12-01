import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import History from "../atoms/icons/history";
import Home from "../atoms/icons/home";
import Settings from "../atoms/icons/settings";
import { ActionPill } from "../molecules";
import HapticPressable from "../atoms/HapticPressable";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { ActionMenu } from "./ActionMenu";

import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { glowFor, Sheen } from "@/components/ui/atoms/Glass";
import {
  setTabBarCollapsed,
  useTabBarCollapsed,
} from "@/hooks/useTabBarCollapse";
import { useSegments } from "expo-router";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/utils/cn";
import { isPhotoRoute } from "@/components/ui/glass";
import { useColorfulTheme } from "@/contexts/AppearanceContext";
import { usePalette } from "@/hooks/usePalette";
import { useTourTarget } from "@/components/tour/targets";

const iconMappings = {
  index: Home,
  settings: Settings,
  history: History,
} as Record<
  string,
  React.FC<{ isActive?: boolean; size?: number; tone?: "dark" | "light" }>
>;

/** iOS 26's own material; older systems keep the drawn bar. */
const LIQUID = isLiquidGlassAvailable();

const fabShadow = {
  shadowColor: "#000",
  shadowOffset: { width: 0, height: 4 },
  shadowOpacity: 0.3,
  shadowRadius: 4.65,
  elevation: 8,
};

export function CustomTabBar({
  state,
  descriptors,
  navigation,
}: BottomTabBarProps) {
  // Expo Router's typed-route segment tuple comes from the gitignored
  // `.expo/types`, absent in CI; treat segments as a plain string array so
  // depth checks type-check without the generated route types.
  const segments = useSegments() as string[];
  const { sessionTier } = useAuth();
  const [isActionMenuVisible, setIsActionMenuVisible] = useState(false);
  // Everything behind the button moves money, and an email-only session
  // cannot. The home banner says why and offers the passkey; the button just
  // stops pretending.
  const readOnly = sessionTier === "entry";

  const collapsed = useTabBarCollapsed();
  // A new tab starts at its top, so the bar opens with it.
  React.useEffect(() => setTabBarCollapsed(false), [state.index]);

  const actionsTarget = useTourTarget("actions");
  const fabScale = useSharedValue(1);
  const fabOpacity = useSharedValue(1);

  const isHome = segments[0] === "(tabs)" && segments[1] === undefined;
  const colorful = useColorfulTheme();
  const onPhoto = isPhotoRoute(segments, colorful);
  const palette = usePalette();
  // The same fill as Add money: white on the photo, the primary fill off it.
  const fabTint = onPhoto
    ? "#FFFFFF"
    : palette.dark
      ? palette.primary
      : "#0A0A0A";
  const isSettingsSubPage =
    segments[0] === "(tabs)" &&
    segments[1] === "settings" &&
    segments[2] !== undefined;

  React.useEffect(() => {
    fabOpacity.value = withTiming(isActionMenuVisible ? 0 : 1, {
      duration: 200,
    });
  }, [isActionMenuVisible, fabOpacity]);

  const fabStyle = useAnimatedStyle(() => {
    return {
      transform: [{ scale: fabScale.value }],
      opacity: fabOpacity.value,
    };
  });

  if (isSettingsSubPage) {
    return null;
  }

  const handleFabPress = () => {
    fabScale.value = withSequence(
      withTiming(0.9, { duration: 100 }),
      withSpring(1, { damping: 15, stiffness: 200 })
    );

    setIsActionMenuVisible(true);
  };

  return (
    <>
      <ContainerWrapper
        withBlur={!onPhoto && !LIQUID}
        blurTint={palette.dark ? "dark" : "light"}
      >
        <ActionPill
          liquid
          collapsed={collapsed}
          onExpand={() => setTabBarCollapsed(false)}
          // The tab roots sit on the photo, so their bar is glass; any white
          // screen keeps the solid pill.
          variant={onPhoto ? "glass" : "solid"}
          items={state.routes.map((route, index) => {
            const { options } = descriptors[route.key];
            const isFocused = state.index === index;

            const onPress = () => {
              const event = navigation.emit({
                type: "tabPress",
                target: route.key,
                canPreventDefault: true,
              });

              if (event.defaultPrevented) return;

              // A tab lands on the tab, not on wherever it was left. Settings
              // is the only one with a stack under it, and something that deep
              // links into that stack (the home banner does) otherwise leaves
              // the tab pointing at a sub-screen with no way back to the list.
              if (route.name === "settings") {
                (
                  navigation.navigate as unknown as (
                    name: string,
                    params: { screen: string }
                  ) => void
                )(route.name, { screen: "index" });
                return;
              }
              if (!isFocused) navigation.navigate(route.name);
            };

            const onLongPress = () => {
              navigation.emit({
                type: "tabLongPress",
                target: route.key,
              });
            };

            return {
              icon: iconMappings[route.name],
              onPress,
              onLongPress,
              isActive: isFocused,
              accessibilityLabel: options.tabBarAccessibilityLabel,
              testID: options.title,
            };
          })}
        />

        {isHome && (
          // REANIMATED-EXCEPTION
          <Animated.View
            className="absolute right-4 top-2.5 z-[2]"
            style={fabStyle}
          >
            <View ref={actionsTarget} collapsable={false}>
              <HapticPressable
                className={cn(
                  // The same fill as Add money in each theme: white on the
                  // photo, the primary fill off it. One primary action, one fill.
                  // On liquid glass that fill becomes the glass's tint instead.
                  "h-[50px] w-[50px] items-center justify-center rounded-[28px]",
                  !LIQUID && (onPhoto ? "bg-white" : "bg-primary"),
                  readOnly && "opacity-30"
                )}
                // PLATFORM-SHADOW
                style={LIQUID ? glowFor(fabTint) : fabShadow}
                onPress={handleFabPress}
                disabled={readOnly}
                accessibilityLabel={
                  readOnly ? "Sign in with your passkey to send" : "Actions"
                }
              >
                {LIQUID && (
                  <GlassView
                    glassEffectStyle="regular"
                    tintColor={fabTint}
                    isInteractive
                    style={[StyleSheet.absoluteFill, { borderRadius: 28 }]}
                  />
                )}
                {LIQUID && <Sheen />}
                <Ionicons
                  name="add"
                  size={28}
                  color={onPhoto ? "black" : palette.primaryForeground}
                />
              </HapticPressable>
            </View>
          </Animated.View>
        )}
      </ContainerWrapper>

      <ActionMenu
        visible={isActionMenuVisible}
        onClose={() => setIsActionMenuVisible(false)}
      />
    </>
  );
}

const ContainerWrapper = ({
  children,
  withBlur,
  blurTint,
}: {
  children: React.ReactNode;
  withBlur?: boolean;
  blurTint: "light" | "dark";
}) => {
  const insets = useSafeAreaInsets();
  const bottom = insets.bottom + 8;
  if (!withBlur) {
    return (
      <View
        className="absolute left-0 right-0 z-[1] flex-row items-center justify-between px-4 pt-2.5"
        // MEASURED-LAYOUT (safe-area inset)
        style={{ bottom }}
      >
        {children}
      </View>
    );
  }
  // No `blurMethod` here on purpose: this BlurView has no blurTarget, so
  // Android has always fallen back to no blur, and naming the method only
  // earned a warning on every mount. iOS blurs natively either way.
  return (
    <BlurView
      intensity={10}
      tint={blurTint}
      className="absolute left-0 right-0 z-[1] flex-row items-center justify-between px-4 pt-2.5"
      // MEASURED-LAYOUT (safe-area inset)
      style={{ bottom }}
    >
      {children}
    </BlurView>
  );
};
