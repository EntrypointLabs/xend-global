import React from "react";
import { ActivityIndicator, Linking, Share, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { useQuery } from "@tanstack/react-query";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { PillButton } from "@/components/ui/kit";
import { useToast } from "@/contexts/ToastContext";
import { usePalette } from "@/hooks/usePalette";
import { apiClient } from "@/utils/apiClient";
import {
  LEADERBOARD_URL,
  MY_REFERRALS_KEY,
  displayLink,
  referralShareMessage,
} from "@/utils/referrals";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;

/**
 * Invite friends, after Wise's invite page: the hero says what it is, the
 * link sits under it with Copy, and one row gives the count with a way to the
 * leaderboard, which lives on the website.
 */
export default function InviteScreen() {
  const router = useRouter();
  const palette = usePalette();
  const { showToast } = useToast();
  const mine = useQuery({
    queryKey: MY_REFERRALS_KEY,
    queryFn: () => apiClient.getMyReferrals(),
  });
  const close = () =>
    router.canGoBack() ? router.back() : router.replace("/(tabs)");

  if (mine.isError) {
    return (
      <ErrorState
        message="We couldn't load your invite link. Check your connection and try again."
        onRetry={() => void mine.refetch()}
        onClose={close}
      />
    );
  }

  const data = mine.data;

  const copy = async () => {
    if (!data) return;
    await Clipboard.setStringAsync(data.link);
    showToast("Link copied");
  };

  return (
    <FeatureScreen
      footer={
        <PillButton
          title="Share invite"
          disabled={!data}
          onPress={() => {
            if (data) void Share.share({ message: referralShareMessage(data) });
          }}
        />
      }
    >
      <View className="overflow-hidden rounded-[28px] bg-muted px-6 pb-5 pt-7">
        <Typography
          accessibilityRole="header"
          className="max-w-[220px] text-[34px] uppercase leading-[34px] tracking-[-1px] text-ink"
          style={DISPLAY}
        >
          Invite your friends
        </Typography>
        <Typography
          weight="500"
          className="mt-2 max-w-[190px] text-[14px] leading-[20px] text-foreground/55"
        >
          Every friend who joins moves you up the board.
        </Typography>
        <View className="absolute -bottom-2 -right-3">
          <Illustration name="invite" size={156} />
        </View>
        <View className="h-20" />
      </View>

      <Typography weight="500" className="mt-7 text-[13px] text-foreground/50">
        Your invite link
      </Typography>
      <View className="mt-2 h-14 flex-row items-center rounded-[20px] bg-foreground/[0.04] pl-4 pr-2">
        {data ? (
          <Typography
            weight="600"
            numberOfLines={1}
            selectable
            className="flex-1 text-[15px] text-ink"
          >
            {displayLink(data.link)}
          </Typography>
        ) : (
          <View className="flex-1">
            <ActivityIndicator color={palette.fg(0.4)} />
          </View>
        )}
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel="Copy invite link"
          disabled={!data}
          onPress={() => void copy()}
          className="h-10 items-center justify-center rounded-full bg-ink px-4"
        >
          <Typography weight="700" className="text-[14px] text-background">
            Copy
          </Typography>
        </HapticPressable>
      </View>

      {data?.canClaim ? (
        <HapticPressable
          accessibilityRole="link"
          onPress={() => router.push("/invite/code")}
          className="mt-2 h-11 justify-center self-start"
        >
          <Typography weight="600" className="text-[14px] text-ink underline">
            Got a code from a friend?
          </Typography>
        </HapticPressable>
      ) : null}

      {data ? (
        <HapticPressable
          accessibilityRole="link"
          accessibilityHint="Opens the leaderboard on prydd.co"
          onPress={() => void Linking.openURL(LEADERBOARD_URL)}
          className="mt-7 h-14 flex-row items-center"
        >
          <Typography
            weight="700"
            className="flex-1 text-[16px] tabular-nums text-ink"
          >
            {data.referrals === 0
              ? "No friends joined yet"
              : data.referrals === 1
                ? "1 friend joined"
                : `${data.referrals} friends joined`}
          </Typography>
          <Typography
            weight="500"
            className="mr-1 text-[14px] text-foreground/55"
          >
            See leaderboard
          </Typography>
          <Ionicons name="chevron-forward" size={16} color={palette.fg(0.45)} />
        </HapticPressable>
      ) : null}
    </FeatureScreen>
  );
}
