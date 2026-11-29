import { GlassButton } from "@/components/ui/atoms/Glass";
import React, { useState } from "react";
import { ActivityIndicator, Alert, Share, TextInput, View } from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { ScreenLayout } from "@/components/ui/layout";
import { useToast } from "@/contexts/ToastContext";
import { useDebounce } from "@/hooks/useDebounce";
import { usePalette } from "@/hooks/usePalette";
import { apiClient, apiErrorMessage } from "@/utils/apiClient";
import {
  AVAILABILITY_MESSAGES,
  NAME_MIN_LENGTH,
  sanitizeNameInput,
  type PryddName,
} from "@/utils/names";

const MY_NAME_KEY = ["names", "me"] as const;

/**
 * Placeholder Prydd Name screen: choose a public name, which becomes
 * `<name>.prydd.sol` (anyone can send to it) and `<name>.prydd.co` (a public
 * card). Opt-in, with the privacy trade-off stated before anything is made.
 * The working parts are final; the layout is a stand-in until it is designed.
 */
export default function PryddNameScreen() {
  const palette = usePalette();
  const mine = useQuery({
    queryKey: MY_NAME_KEY,
    queryFn: () => apiClient.getMyName(),
  });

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
          Your Prydd name
        </Typography>

        {mine.isPending ? (
          <ActivityIndicator className="mt-10" color={palette.foreground} />
        ) : mine.isError ? (
          <Typography className="mt-6 text-[15px] text-destructive">
            Couldn&apos;t load your name. Go back and try again.
          </Typography>
        ) : mine.data ? (
          <HeldName name={mine.data} />
        ) : (
          <ChooseName />
        )}
      </View>
    </ScreenLayout>
  );
}

function HeldName({ name }: { name: PryddName }) {
  const palette = usePalette();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const release = useMutation({
    mutationFn: () => apiClient.releaseName(),
    onSuccess: () => {
      showToast("Name removed");
      void queryClient.invalidateQueries({ queryKey: MY_NAME_KEY });
    },
    onError: (err) =>
      showToast(
        apiErrorMessage(err) ?? "Couldn't remove your name. Try again."
      ),
  });

  const confirmRelease = () =>
    Alert.alert(
      `Remove ${name.name}?`,
      `${name.solName} and ${name.url.replace("https://", "")} stop working straight away. Nobody else can take the name for 30 days.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => release.mutate(),
        },
      ]
    );

  return (
    <>
      <View className="mt-6 rounded-3xl bg-card p-5">
        <Typography
          weight="700"
          selectable
          className="text-2xl text-foreground"
        >
          {name.name}
        </Typography>
        <Typography selectable className="mt-1 text-[15px] text-foreground/60">
          {name.solName}
        </Typography>
        <Typography selectable className="text-[15px] text-foreground/60">
          {name.url.replace("https://", "")}
        </Typography>
        <Typography className="mt-4 text-sm text-foreground/40">
          Points to
        </Typography>
        <Typography
          selectable
          className="mt-1 font-mono text-sm text-foreground"
        >
          {name.address}
        </Typography>
      </View>

      <HapticPressable
        accessibilityRole="button"
        onPress={() =>
          void Share.share({
            message: `Send me dollars on Prydd: ${name.url}`,
          })
        }
        className="mt-4 h-14 items-center justify-center rounded-full bg-primary"
      >
        <Typography
          weight="700"
          className="text-[15px] text-primary-foreground"
        >
          Share my link
        </Typography>
      </HapticPressable>

      <HapticPressable
        accessibilityRole="button"
        accessibilityState={{ busy: release.isPending }}
        disabled={release.isPending}
        onPress={confirmRelease}
        className="mt-3 h-14 items-center justify-center rounded-full"
      >
        {release.isPending ? (
          <ActivityIndicator color={palette.destructive} />
        ) : (
          <Typography weight="600" className="text-[15px] text-destructive">
            Remove name
          </Typography>
        )}
      </HapticPressable>
    </>
  );
}

function ChooseName() {
  const palette = usePalette();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const debounced = useDebounce(input, 400);

  const check = useQuery({
    queryKey: ["names", "availability", debounced],
    queryFn: () => apiClient.checkNameAvailability(debounced),
    enabled: debounced.length >= NAME_MIN_LENGTH,
    staleTime: 10_000,
  });

  const claim = useMutation({
    mutationFn: (name: string) => apiClient.claimName(name),
    onSuccess: (name) => {
      showToast(`You're ${name.name}`);
      queryClient.setQueryData(MY_NAME_KEY, name);
    },
    onError: (err) =>
      setError(apiErrorMessage(err) ?? "Couldn't save your name. Try again."),
  });

  const settled = debounced === input && !check.isFetching;
  const result = settled ? check.data : undefined;
  const available = result?.available === true;
  const status =
    input.length > 0 && input.length < NAME_MIN_LENGTH
      ? AVAILABILITY_MESSAGES.too_short
      : result && !result.available
        ? AVAILABILITY_MESSAGES[result.reason]
        : available
          ? `${input}.prydd.sol is available`
          : null;

  const confirmClaim = () =>
    Alert.alert(
      `Make ${input} public?`,
      `Anyone who looks up ${input}.prydd.sol or visits ${input}.prydd.co will see your account address, and from it your balance and payments on Solana.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Make it public", onPress: () => claim.mutate(input) },
      ]
    );

  return (
    <>
      <Typography
        weight="500"
        className="mt-3 text-[15px] leading-6 text-foreground/40"
      >
        Choose a name people can send you dollars with, from Prydd or any Solana
        wallet. You also get a link to share.
      </Typography>

      <View className="mt-6 h-14 flex-row items-center rounded-2xl bg-card px-4">
        <TextInput
          value={input}
          onChangeText={(text) => {
            setInput(sanitizeNameInput(text));
            setError(null);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          placeholder="yourname"
          placeholderTextColor={palette.fg(0.3)}
          accessibilityLabel="Name"
          editable={!claim.isPending}
          className="flex-1 text-[17px] text-foreground"
        />
        <Typography className="text-[17px] text-foreground/40">
          .prydd.sol
        </Typography>
      </View>

      <View className="mt-2 min-h-5">
        {error ? (
          <Typography
            accessibilityLiveRegion="polite"
            className="text-sm text-destructive"
          >
            {error}
          </Typography>
        ) : status ? (
          <Typography
            accessibilityLiveRegion="polite"
            className={
              available ? "text-sm text-primary" : "text-sm text-foreground/50"
            }
          >
            {status}
          </Typography>
        ) : null}
      </View>

      <View className="mt-6 flex-row gap-2 rounded-2xl bg-card p-4">
        <Ionicons
          name="eye-outline"
          size={18}
          color={palette.fg(0.5)}
          style={{ marginTop: 1 }}
        />
        <Typography className="flex-1 text-sm leading-5 text-foreground/60">
          Your name is public. Anyone can see the account address it points to,
          and from that address your balance and payments on Solana.
        </Typography>
      </View>

      <View className="flex-1" />

      <HapticPressable
        accessibilityRole="button"
        accessibilityState={{
          disabled: !available || claim.isPending,
          busy: claim.isPending,
        }}
        disabled={!available || claim.isPending}
        onPress={confirmClaim}
        className={
          available
            ? "mb-2 h-14 items-center justify-center rounded-full bg-primary"
            : "mb-2 h-14 items-center justify-center rounded-full bg-primary/50"
        }
      >
        {claim.isPending ? (
          <ActivityIndicator color={palette.primaryForeground} />
        ) : (
          <Typography
            weight="700"
            className="text-[15px] text-primary-foreground"
          >
            Claim name
          </Typography>
        )}
      </HapticPressable>
    </>
  );
}
