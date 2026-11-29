import { GlassButton } from "@/components/ui/atoms/Glass";
import React, { useState } from "react";
import { ActivityIndicator, Share, TextInput, View } from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { ScreenLayout } from "@/components/ui/layout";
import { useToast } from "@/contexts/ToastContext";
import { apiClient, apiErrorMessage } from "@/utils/apiClient";
import { referralShareMessage } from "@/utils/referrals";
import { usePalette } from "@/hooks/usePalette";

const MY_REFERRALS_KEY = ["referrals", "me"] as const;

/**
 * Placeholder Invite screen: shows the Consumer's code and how many people
 * joined with it, shares it, and lets a new Account add whoever brought it.
 * The working parts are final; the layout is a stand-in until it is designed.
 */
export default function InviteScreen() {
  const palette = usePalette();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mine = useQuery({
    queryKey: MY_REFERRALS_KEY,
    queryFn: () => apiClient.getMyReferrals(),
  });

  const claim = useMutation({
    mutationFn: (value: string) => apiClient.claimReferral(value),
    onSuccess: () => {
      setCode("");
      showToast("Code added");
      void queryClient.invalidateQueries({ queryKey: MY_REFERRALS_KEY });
    },
    onError: (err) =>
      setError(apiErrorMessage(err) ?? "Couldn't add that code. Try again."),
  });

  const share = () => {
    if (!mine.data) return;
    void Share.share({ message: referralShareMessage(mine.data) });
  };

  const trimmed = code.trim();

  return (
    <ScreenLayout>
      <View className="flex-1 px-3">
        <GlassButton
          radius={999}
          onPress={() => router.back()}
          className="size-10 items-center justify-center rounded-full"
          fallbackClassName="border border-foreground/[0.08] bg-card"
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={20} color={palette.foreground} />
        </GlassButton>

        <Typography
          weight="700"
          accessibilityRole="header"
          className="mt-6 text-3xl text-foreground"
        >
          Invite friends
        </Typography>

        {mine.isPending ? (
          <ActivityIndicator className="mt-10" color={palette.foreground} />
        ) : mine.isError ? (
          <Typography className="mt-6 text-[15px] text-destructive">
            Couldn&apos;t load your invite code. Go back and try again.
          </Typography>
        ) : (
          <>
            <Typography
              weight="500"
              className="mt-3 text-[15px] leading-6 text-foreground/40"
            >
              Share your code. Everyone who joins with it counts toward your
              place on the leaderboard.
            </Typography>

            <View className="mt-6 rounded-3xl bg-card p-5">
              <Typography className="text-sm text-foreground/40">
                Your code
              </Typography>
              <Typography
                weight="700"
                selectable
                className="mt-1 text-3xl tracking-widest text-foreground"
              >
                {mine.data.code}
              </Typography>
              <Typography className="mt-3 text-sm text-foreground/40">
                {mine.data.referrals === 1
                  ? "1 friend joined"
                  : `${mine.data.referrals} friends joined`}
              </Typography>
            </View>

            <HapticPressable
              accessibilityRole="button"
              onPress={share}
              className="mt-4 h-14 items-center justify-center rounded-full bg-primary"
            >
              <Typography
                weight="700"
                className="text-[15px] text-primary-foreground"
              >
                Share invite
              </Typography>
            </HapticPressable>

            {mine.data.canClaim ? (
              <View className="mt-8">
                <Typography
                  weight="600"
                  className="text-[15px] text-foreground"
                >
                  Got a code from a friend?
                </Typography>
                <View className="mt-3 flex-row gap-2">
                  <TextInput
                    value={code}
                    onChangeText={(text) => {
                      setCode(text.toUpperCase());
                      setError(null);
                    }}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={16}
                    placeholder="Enter code"
                    placeholderTextColor={palette.fg(0.3)}
                    accessibilityLabel="Friend's invite code"
                    editable={!claim.isPending}
                    className="h-12 flex-1 rounded-2xl bg-card px-4 text-[15px] text-foreground"
                  />
                  <HapticPressable
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: !trimmed || claim.isPending,
                      busy: claim.isPending,
                    }}
                    disabled={!trimmed || claim.isPending}
                    onPress={() => claim.mutate(trimmed)}
                    className="h-12 items-center justify-center rounded-2xl bg-primary px-5"
                  >
                    {claim.isPending ? (
                      <ActivityIndicator color={palette.primaryForeground} />
                    ) : (
                      <Typography
                        weight="700"
                        className="text-[15px] text-primary-foreground"
                      >
                        Add
                      </Typography>
                    )}
                  </HapticPressable>
                </View>
                {error ? (
                  <Typography
                    accessibilityLiveRegion="polite"
                    className="mt-2 text-sm text-destructive"
                  >
                    {error}
                  </Typography>
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </View>
    </ScreenLayout>
  );
}
