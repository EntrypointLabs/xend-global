import React, { useEffect, useMemo, useState } from "react";
import { Redirect, Stack, useSegments } from "expo-router";
import { AppState, AppStateStatus, LogBox, Platform, View } from "react-native";
import { SEED_DEMO } from "@/utils/devSeed";

import { StatusBar } from "expo-status-bar";
import "react-native-reanimated";
import "@/global.css";
import "@/utils/cssInteropSetup";
import { installPrivyRequestLog } from "@/utils/privyRequestLog";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import {
  AppLockProvider,
  BACKGROUND_GRACE_PERIOD_MS,
  useAppLock,
} from "@/contexts/AppLockContext";
import { ScreenThemeProvider } from "@/contexts/ScreenThemeContext";
import { useColorScheme } from "@/hooks/useColorScheme";
import { isPhotoRoute } from "@/components/ui/glass";
import {
  AppearanceProvider,
  loadAppearance,
  useColorfulTheme,
} from "@/contexts/AppearanceContext";
import { usePalette } from "@/hooks/usePalette";
import * as SystemUI from "expo-system-ui";
import { ModalFlowProvider } from "@/contexts/ModalFlowContext";
import { ToastProvider } from "@/contexts/ToastContext";
import {
  BlurTargetProvider,
  BlurTargetHost,
} from "@/contexts/BlurTargetContext";
import * as Sentry from "@sentry/react-native";
import Constants from "expo-constants";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { FullWindowOverlay } from "react-native-screens";
import { privacyCover } from "@/modules/privacy-cover/src";
import { FrostBlurView } from "@/components/ui/atoms/FrostBlurView";
import { PaymentApprovalHost } from "@/components/payment-approval/PaymentApprovalHost";
import { AnalyticsWatch } from "@/components/AnalyticsWatch";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { PrivyProvider } from "@privy-io/expo";
import { installPasskeyLabels } from "@/utils/passkeyLabel";

import * as SplashScreen from "expo-splash-screen";
import {
  Inter_100Thin,
  Inter_200ExtraLight,
  Inter_300Light,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  Inter_800ExtraBold,
  Inter_900Black,
  Inter_100Thin_Italic,
  Inter_200ExtraLight_Italic,
  Inter_300Light_Italic,
  Inter_400Regular_Italic,
  Inter_500Medium_Italic,
  Inter_600SemiBold_Italic,
  Inter_700Bold_Italic,
  Inter_800ExtraBold_Italic,
  Inter_900Black_Italic,
  useFonts,
} from "@expo-google-fonts/inter";
import LoadingScreen from "@/components/ui/layout/LoadingScreen";
import LockScreen from "@/components/ui/layout/LockScreen";
import { usePendingWatch } from "@/hooks/useTransfers";
import { watchTransfersForBalance } from "@/utils/balanceFollowsActivity";
import {
  useArrivalNotices,
  useNotificationRouting,
  usePushRegistration,
} from "@/hooks/usePushRegistration";

// Before PrivyProvider mounts: the Privy client keeps the fetch it finds then.
installPasskeyLabels(globalThis);

// Runs before any provider mounts, so the first Privy call is already covered.
installPrivyRequestLog();

// An unsigned simulator build has no keychain entitlement, so in the demo every
// secure read and write raised an error toast over the screen being shown.
if (SEED_DEMO) {
  LogBox.ignoreLogs(["A required entitlement isn't present"]);
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 2 } },
});
watchTransfersForBalance(queryClient);

/**
 * Bridges React Native's AppState into React Query's focusManager so queries
 * refetch on foreground. `focusManager` handles this via the browser
 * `visibilitychange` event on web, so only wire it up on native.
 */
function ReactQueryFocusBridge() {
  useEffect(() => {
    if (Platform.OS === "web") return;
    const sub = AppState.addEventListener("change", (state: AppStateStatus) => {
      focusManager.setFocused(state === "active");
    });
    return () => sub.remove();
  }, []);
  return null;
}

// Keep the native splash up until the app is ready, then hand off to the
// matching JS splash (LoadingScreen) — no white flash in between.
SplashScreen.preventAutoHideAsync();

// Error tracking in release builds only, and only when a DSN is configured.
const SENTRY_DSN = process.env.EXPO_PUBLIC_SENTRY_DSN;
const SENTRY_ENABLED = !__DEV__ && !!SENTRY_DSN;

if (SENTRY_ENABLED) {
  const app = Constants.expoConfig;
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT ?? "production",
    release: app?.version ? `${app.slug ?? "prydd"}@${app.version}` : undefined,
    dist: app?.ios?.buildNumber ?? app?.android?.versionCode?.toString(),
    sendDefaultPii: true,
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1,
    integrations: [
      Sentry.mobileReplayIntegration(),
      Sentry.feedbackIntegration(),
    ],
  });
}

const FULL_SCREEN_ROUTES = [
  "do-more/index",
  "do-more/[feature]",
  "split-bill",
  "convert-price",
  "find-atm",
  "add-naira",
  "verify-identity",
  "naira-limits",
  "invite/index",
  "invite/code",
  "name/index",
  "name/choose",
  "earn/[provider]",
  "token/[mint]",
  "swap/fund",
  "swap/review",
  "swap/deposit",
  "swap/bank",
  "swap/payout",
] as const;

const SLIDE_OVER = {
  animation: "slide_from_right",
  gestureEnabled: true,
  fullScreenGestureEnabled: true,
} as const;

function AuthLayout() {
  const segments = useSegments();
  const { isAuthenticated, needsContactEmail } = useAuth();
  const colorScheme = useColorScheme();
  // The tab roots sit on a dark photo. Kept to a boolean so the memo below only
  // rebuilds when one of them is entered or left, not on every navigation.
  // The theme preview is black in either theme.
  const onPhoto =
    isPhotoRoute(segments as string[], useColorfulTheme()) ||
    (segments as string[])[2] === "theme-preview";
  const { background } = usePalette();

  // The screens are held apart from this component's own renders on purpose.
  // `useSegments()` above changes on every navigation, and without this the
  // whole app below re-rendered each time a tab was tapped: every provider,
  // every mounted screen, the lot. Memoising the element means a navigation
  // re-renders the navigator and the screen it is going to, and nothing else.
  const screens = useMemo(
    () => (
      <ScreenThemeProvider>
        <ModalFlowProvider>
          <ToastProvider>
            <BlurTargetHost>
              {/* Every route switches in place as before; the full-screen
              feature pages slide over Home and swipe back to it. */}
              <Stack
                screenOptions={{
                  headerShown: false,
                  animation: "none",
                  // What shows behind a screen while it slides in.
                  contentStyle: { backgroundColor: background },
                }}
              >
                {FULL_SCREEN_ROUTES.map((name) => (
                  <Stack.Screen key={name} name={name} options={SLIDE_OVER} />
                ))}
                {/* Drawn over Home, which stays on screen blurred behind it;
                the screen animates itself open from the total. */}
                <Stack.Screen
                  name="balance/index"
                  options={{
                    presentation: "transparentModal",
                    animation: "none",
                    contentStyle: { backgroundColor: "transparent" },
                  }}
                />
              </Stack>
            </BlurTargetHost>
            <StatusBar
              style={colorScheme === "dark" || onPhoto ? "light" : "dark"}
            />
          </ToastProvider>
        </ModalFlowProvider>
      </ScreenThemeProvider>
    ),
    [colorScheme, onPhoto, background]
  );

  if (isAuthenticated === null) {
    return <LoadingScreen />;
  }

  const inAuthGroup = segments[0] === "(auth)";
  // Sign-up starts at the address, before there is a session, so the email
  // screen is reachable signed out. It stays outside the auth group because a
  // sign-up finishes on it too, after the session exists.
  const atEmailScreen = segments[0] === "add-email";

  if (!isAuthenticated && !inAuthGroup && !atEmailScreen) {
    return <Redirect href="/login" withAnchor />;
  }

  // Before the tabs, and from anywhere. An Account needs a contact address:
  // the recovery signer is anchored on it, so a signed-in Consumer without one
  // has no Account at all. Deriving this from what is on file rather than from
  // a flag raised during sign-up means an interrupted sign-up resumes instead
  // of leaving somebody on a dashboard nothing has been created for.
  if (isAuthenticated && needsContactEmail && !atEmailScreen) {
    return <Redirect href="/add-email" withAnchor />;
  }

  if (isAuthenticated && inAuthGroup) {
    return <Redirect href="/(tabs)" withAnchor />;
  }

  return screens;
}

// Sheets and native modals draw above the root view, so on iOS the cover has to
// go in the window itself. Android has no equivalent: there it stays a view over
// the root, and a native modal that is open will still show above it.
const CoverHost = Platform.OS === "ios" ? FullWindowOverlay : React.Fragment;

// Strong enough that a Balance cannot be read through it.
const OBSCURED_BLUR_INTENSITY = 85;

/**
 * What the app switcher and the notification shade show in place of the
 * screen: the same screen, blurred, so it reads as the app set aside rather
 * than as a fault. Android cannot blur what is behind a plain view, and only
 * covers once the app is already in the background, so it keeps the splash.
 */
function ObscuredCover() {
  if (Platform.OS !== "ios") return <LoadingScreen />;
  return (
    <FrostBlurView intensity={OBSCURED_BLUR_INTENSITY} className="flex-1" />
  );
}

/**
 * App lock: once signed in and out of the auth stack, the biometric unlock
 * overlays the app rather than replacing it. Whatever screen or sheet was open
 * stays mounted underneath, so unlocking returns to exactly where the Consumer
 * left off instead of resetting the navigator.
 *
 * `isObscured` covers content the instant the app isn't active (e.g. the OS
 * app-switcher snapshot), even during the grace period before the lock kicks in.
 */
function AppCover() {
  const segments = useSegments();
  const { isAuthenticated } = useAuth();
  const { isLocked, isObscured, promptReady } = useAppLock();
  const covering = !!isAuthenticated && segments[0] !== "(auth)";

  useEffect(() => {
    privacyCover.configure(covering && promptReady, BACKGROUND_GRACE_PERIOD_MS);
  }, [covering, promptReady]);

  if (!covering) return null;
  if (!isLocked && !isObscured) return null;

  return (
    <CoverHost>
      <View className="absolute inset-0">
        {isLocked ? <LockScreen /> : <ObscuredCover />}
      </View>
    </CoverHost>
  );
}

function RootLayout() {
  const [loaded, error] = useFonts({
    Inter_100Thin,
    Inter_200ExtraLight,
    Inter_300Light,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
    Inter_900Black,
    Inter_100Thin_Italic,
    Inter_200ExtraLight_Italic,
    Inter_300Light_Italic,
    Inter_400Regular_Italic,
    Inter_500Medium_Italic,
    Inter_600SemiBold_Italic,
    Inter_700Bold_Italic,
    Inter_800ExtraBold_Italic,
    Inter_900Black_Italic,
    Montserrat_900Black: require("@/assets/fonts/Montserrat-Black.ttf"),
  });

  const [fontTimeout, setFontTimeout] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setFontTimeout(true), 3000);
    return () => clearTimeout(timer);
  }, []);

  const [appearanceLoaded, setAppearanceLoaded] = useState(false);
  useEffect(() => {
    loadAppearance().finally(() => setAppearanceLoaded(true));
  }, []);

  const ready = (loaded || !!error || fontTimeout) && appearanceLoaded;

  useEffect(() => {
    if (ready) {
      SplashScreen.hideAsync();
    }
  }, [ready]);

  if (!ready) {
    return <LoadingScreen />;
  }

  return (
    <PrivyAppShell>
      <QueryClientProvider client={queryClient}>
        <ReactQueryFocusBridge />
        <GestureHandlerRootView style={{ flex: 1 }}>
          <ThemedRoot>
            <AppearanceProvider>
              <AuthProvider>
                <ActivityWatch />
                <AnalyticsWatch />
                <AppLockProvider>
                  <BlurTargetProvider>
                    {/* The New Architecture flattens layout-only views, which
                      would leave every z-index in the app (tab bar, sheets,
                      toasts) competing directly with AppCover. A view that
                      can't be flattened keeps them all in here. */}
                    <View collapsable={false} className="flex-1">
                      <BottomSheetModalProvider>
                        <AuthLayout />
                      </BottomSheetModalProvider>
                    </View>
                    <PaymentApprovalHost />
                    <AppCover />
                  </BlurTargetProvider>
                </AppLockProvider>
              </AuthProvider>
            </AppearanceProvider>
          </ThemedRoot>
        </GestureHandlerRootView>
      </QueryClientProvider>
    </PrivyAppShell>
  );
}

/**
 * Watches for money arriving, from wherever the Consumer happens to be.
 *
 * Mounted above the screens rather than on one of them: a deposit lands
 * whether or not the activity feed is open, and before this it stayed
 * invisible until something else happened to refetch.
 */
function ActivityWatch() {
  usePendingWatch();
  usePushRegistration();
  useNotificationRouting();
  useArrivalNotices();
  return null;
}

/**
 * Wraps the app in `<PrivyProvider>`. Privy is the only auth path and requires
 * `EXPO_PUBLIC_PRIVY_APP_ID`; a Solana embedded wallet is created on login.
 */
function PrivyAppShell({ children }: { children: React.ReactNode }) {
  const configuredAppId = process.env.EXPO_PUBLIC_PRIVY_APP_ID;
  const configuredClientId = process.env.EXPO_PUBLIC_PRIVY_CLIENT_ID;

  if (!configuredAppId) {
    // A release build with no app id cannot sign anyone in, and a placeholder
    // would only move the failure to the first passkey prompt.
    if (!__DEV__) {
      throw new Error("EXPO_PUBLIC_PRIVY_APP_ID is not set");
    }
    console.warn(
      "[PrivyAppShell] EXPO_PUBLIC_PRIVY_APP_ID is unset; Privy hooks will not be able to authenticate."
    );
  }

  if (!configuredClientId) {
    console.warn(
      "[PrivyAppShell] EXPO_PUBLIC_PRIVY_CLIENT_ID is unset; native builds need the dashboard client ID for the app identifier to be recognized."
    );
  }

  const appId = configuredAppId ?? "placeholder-app-id-privy-app-id-unset";

  return (
    <PrivyProvider
      appId={appId}
      clientId={configuredClientId}
      config={{
        embedded: {
          solana: {
            createOnLogin: "users-without-wallets",
          },
        },
      }}
    >
      {children}
    </PrivyProvider>
  );
}

function ThemedRoot({ children }: { children: React.ReactNode }) {
  const { background } = usePalette();

  // The window behind the React tree: seen under the keyboard, during a
  // rotation and at the edges of a native transition.
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(background).catch(() => {});
  }, [background]);

  return <View className="flex-1">{children}</View>;
}

export default SENTRY_ENABLED ? Sentry.wrap(RootLayout) : RootLayout;
