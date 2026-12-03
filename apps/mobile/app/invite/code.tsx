import React, { useEffect, useState } from "react";
import { TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Footnote, PillButton } from "@/components/ui/kit";
import { useToast } from "@/contexts/ToastContext";
import { usePalette } from "@/hooks/usePalette";
import { apiClient, apiErrorMessage } from "@/utils/apiClient";
import {
  MY_REFERRALS_KEY,
  clearPendingReferral,
  markReferralAskShown,
  pendingReferral,
  setInviteCodeOpen,
} from "@/utils/referrals";
import { withSystemPrompt } from "@/utils/systemPrompt";

const CODE_CHARS = /[^A-Z0-9]/g;

/**
 * "Did a friend invite you?": opened by an invite link, offered once after
 * sign-up, and reachable from Invite friends. A code from a link is already
 * filled in, so adding it is one tap.
 */
export default function InviteCodeScreen() {
  const router = useRouter();
  const palette = usePalette();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ code?: string }>();
  const [code, setCode] = useState(
    (params.code ?? "").toUpperCase().replace(CODE_CHARS, "")
  );
  const [error, setError] = useState<string | null>(null);

  const mine = useQuery({
    queryKey: MY_REFERRALS_KEY,
    queryFn: () => apiClient.getMyReferrals(),
  });

  useEffect(() => {
    setInviteCodeOpen(true);
    void markReferralAskShown();
    void pendingReferral().then((pending) => {
      if (pending) setCode((current) => current || pending);
    });
    return () => {
      setInviteCodeOpen(false);
      // Leaving the page is the answer either way; the code stays reachable
      // from Invite friends, so it is not offered again on every launch.
      void clearPendingReferral();
    };
  }, []);

  const close = () =>
    router.canGoBack() ? router.back() : router.replace("/(tabs)");

  const claim = useMutation({
    mutationFn: (value: string) => apiClient.claimReferral(value),
    onSuccess: () => {
      showToast("Code added");
      void queryClient.invalidateQueries({ queryKey: MY_REFERRALS_KEY });
      close();
    },
    onError: (err) =>
      setError(apiErrorMessage(err) ?? "Couldn't add that code. Try again."),
  });

  const paste = async () => {
    const text = await withSystemPrompt(() => Clipboard.getStringAsync());
    if (!text) return;
    const fromLink = /\/r\/([A-Za-z0-9]{4,16})/.exec(text)?.[1];
    setCode(
      (fromLink ?? text).toUpperCase().replace(CODE_CHARS, "").slice(0, 16)
    );
    setError(null);
  };

  if (mine.data && !mine.data.canClaim) {
    return (
      <FeatureScreen
        leave="close"
        footer={<PillButton title="Done" onPress={close} />}
      >
        <Typography
          accessibilityRole="header"
          weight="700"
          className="mt-2 text-[28px] leading-[34px] tracking-[-0.6px] text-ink"
        >
          {mine.data.referred ? "You're all set" : "Too late for a code"}
        </Typography>
        <Typography
          weight="500"
          className="mt-2 text-[14px] leading-[20px] text-foreground/55"
        >
          {mine.data.referred
            ? "A friend's code is already on your account."
            : "A friend's code can only be added in your first 14 days."}
        </Typography>
      </FeatureScreen>
    );
  }

  const valid = code.length >= 4;

  return (
    <FeatureScreen
      leave="close"
      avoidKeyboard
      footer={
        <View className="gap-3">
          {error ? (
            <Footnote tone="error" className="text-center">
              {error}
            </Footnote>
          ) : null}
          <PillButton
            title="Add code"
            disabled={!valid || !mine.data}
            loading={claim.isPending}
            onPress={() => claim.mutate(code)}
          />
        </View>
      }
    >
      <Typography
        accessibilityRole="header"
        weight="700"
        className="mt-2 text-[28px] leading-[34px] tracking-[-0.6px] text-ink"
      >
        Did a friend invite you?
      </Typography>
      <Typography
        weight="500"
        className="mt-2 text-[14px] leading-[20px] text-foreground/55"
      >
        Add their code so they move up the leaderboard.
      </Typography>
      <View className="mt-8 h-16 flex-row items-center rounded-[20px] bg-foreground/[0.04] pl-5 pr-2">
        <TextInput
          value={code}
          onChangeText={(text) => {
            setCode(text.toUpperCase().replace(CODE_CHARS, ""));
            setError(null);
          }}
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="off"
          autoFocus={!code}
          maxLength={16}
          placeholder="ABC1234"
          placeholderTextColor={palette.fg(0.3)}
          accessibilityLabel="Friend's invite code"
          editable={!claim.isPending}
          className="flex-1 text-[24px] tracking-[3px] text-ink"
        />
        {code ? null : (
          <HapticPressable
            accessibilityRole="button"
            onPress={() => void paste()}
            className="h-10 items-center justify-center rounded-full bg-foreground/[0.06] px-4"
          >
            <Typography weight="700" className="text-[14px] text-ink">
              Paste
            </Typography>
          </HapticPressable>
        )}
      </View>
    </FeatureScreen>
  );
}
