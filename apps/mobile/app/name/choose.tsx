import React, { useRef, useState } from "react";
import { Alert, Pressable, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Footnote, PillButton } from "@/components/ui/kit";
import { useToast } from "@/contexts/ToastContext";
import { useDebounce } from "@/hooks/useDebounce";
import { usePalette } from "@/hooks/usePalette";
import { apiClient, apiErrorMessage } from "@/utils/apiClient";
import {
  AVAILABILITY_MESSAGES,
  MY_NAME_KEY,
  NAME_MIN_LENGTH,
  sanitizeNameInput,
  type MyName,
} from "@/utils/names";

/** One field, after Wise's nickname page: type, see if it's free, claim. */
export default function ChooseNameScreen() {
  const router = useRouter();
  const palette = usePalette();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const inputRef = useRef<TextInput>(null);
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
      queryClient.setQueryData<MyName>(MY_NAME_KEY, {
        name,
        claimsOpen: true,
      });
      showToast(`You're ${name.name}`);
      router.back();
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
          ? `${input}.prydd.sol is free`
          : null;

  const confirmClaim = () =>
    Alert.alert(
      `Make ${input} public?`,
      `Anyone who looks up ${input}.prydd.sol or opens ${input}.prydd.co will see your account address, and from it your balance and payments on Solana.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Make it public", onPress: () => claim.mutate(input) },
      ]
    );

  return (
    <FeatureScreen
      avoidKeyboard
      footer={
        <View className="gap-3">
          {error ? (
            <Footnote tone="error" className="text-center">
              {error}
            </Footnote>
          ) : null}
          <PillButton
            title="Claim name"
            disabled={!available}
            loading={claim.isPending}
            onPress={confirmClaim}
          />
        </View>
      }
    >
      <Typography
        accessibilityRole="header"
        weight="700"
        className="mt-2 text-[28px] leading-[34px] tracking-[-0.6px] text-ink"
      >
        Choose your name
      </Typography>
      <Typography
        weight="500"
        className="mt-2 text-[14px] leading-[20px] text-foreground/55"
      >
        3 to 20 letters, numbers or hyphens.
      </Typography>
      <Pressable
        accessible={false}
        onPress={() => inputRef.current?.focus()}
        className="mt-8 h-16 flex-row items-center rounded-[20px] bg-foreground/[0.04] px-5"
      >
        <TextInput
          ref={inputRef}
          value={input}
          onChangeText={(text) => {
            setInput(sanitizeNameInput(text));
            setError(null);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          autoFocus
          placeholder="yourname"
          placeholderTextColor={palette.fg(0.3)}
          accessibilityLabel="Name"
          editable={!claim.isPending}
          className="flex-1 text-[24px] text-ink"
        />
        <Typography weight="500" className="text-[17px] text-foreground/35">
          .prydd.sol
        </Typography>
      </Pressable>
      <View className="mt-3 min-h-5 flex-row items-center gap-1.5">
        {status ? (
          <>
            {available ? (
              <Ionicons name="checkmark-circle" size={15} color={palette.ink} />
            ) : null}
            <Typography
              accessibilityLiveRegion="polite"
              weight="500"
              className={
                available
                  ? "text-[13px] text-ink"
                  : "text-[13px] text-foreground/55"
              }
            >
              {status}
            </Typography>
          </>
        ) : null}
      </View>
    </FeatureScreen>
  );
}
