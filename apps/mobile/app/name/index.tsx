import React from "react";
import { ActivityIndicator, Alert, Share, View } from "react-native";
import { useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { FeatureIntro } from "@/components/ui/feature/FeatureIntro";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { PillButton } from "@/components/ui/kit";
import { useToast } from "@/contexts/ToastContext";
import { usePalette } from "@/hooks/usePalette";
import { apiClient, apiErrorMessage } from "@/utils/apiClient";
import { MY_NAME_KEY, type PryddName } from "@/utils/names";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;

/**
 * Your Prydd name: an intro until one is chosen, then the name itself with
 * where it works. Choosing happens on its own page, `name/choose`.
 */
export default function PryddNameScreen() {
  const router = useRouter();
  const palette = usePalette();
  const mine = useQuery({
    queryKey: MY_NAME_KEY,
    queryFn: () => apiClient.getMyName(),
  });
  const close = () =>
    router.canGoBack() ? router.back() : router.replace("/(tabs)");

  if (mine.isError) {
    return (
      <ErrorState
        message="We couldn't load your name. Check your connection and try again."
        onRetry={() => void mine.refetch()}
        onClose={close}
      />
    );
  }

  if (mine.isPending) {
    return (
      <FeatureScreen>
        <ActivityIndicator className="mt-16" color={palette.fg(0.4)} />
      </FeatureScreen>
    );
  }

  if (mine.data.name) return <HeldName name={mine.data.name} />;

  return (
    <FeatureIntro
      illustration="name"
      headline="Get paid by name"
      benefits={[
        {
          icon: "at",
          title: "Send by name",
          body: "Anyone on Prydd can send you dollars to yourname. No address to copy.",
        },
        {
          icon: "link",
          title: "A link to share",
          body: "yourname.prydd.co is a page anyone can open to pay you.",
        },
        {
          icon: "eye",
          title: "Public by choice",
          body: "Anyone can see the account it points to. Remove it any time.",
        },
      ]}
      cta={
        mine.data.claimsOpen
          ? {
              title: "Choose your name",
              onPress: () => router.push("/name/choose"),
            }
          : undefined
      }
    />
  );
}

function HeldName({ name }: { name: PryddName }) {
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const palette = usePalette();
  const page = name.url.replace(/^https?:\/\//, "");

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
      `People can no longer send to ${name.name}, and ${page} stops working straight away. Nobody else can take the name for 30 days.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => release.mutate(),
        },
      ]
    );

  const copy = async (value: string) => {
    await Clipboard.setStringAsync(value);
    showToast("Copied");
  };

  return (
    <FeatureScreen
      footer={
        <PillButton
          title="Share my link"
          onPress={() =>
            void Share.share({
              message: `Send me dollars on Prydd: ${name.url}`,
            })
          }
        />
      }
    >
      <View className="overflow-hidden rounded-[28px] bg-muted px-6 pb-6 pt-7">
        <Typography weight="500" className="text-[13px] text-foreground/55">
          Your Prydd name
        </Typography>
        <Typography
          accessibilityRole="header"
          numberOfLines={1}
          adjustsFontSizeToFit
          className="mt-1 max-w-[200px] text-[40px] leading-[44px] tracking-[-1.2px] text-ink"
          style={DISPLAY}
        >
          {name.name}
        </Typography>
        <View className="absolute -right-4 -top-2">
          <Illustration name="name" size={132} />
        </View>
      </View>

      <View className="mt-5">
        <CopyRow
          label="Send me on Prydd"
          value={`@${name.name}`}
          onCopy={() => void copy(`@${name.name}`)}
        />
        {name.snsName ? (
          <CopyRow
            label="Pay me from any wallet"
            value={name.snsName}
            onCopy={() => void copy(name.snsName!)}
          />
        ) : null}
        <CopyRow
          label="My page"
          value={page}
          onCopy={() => void copy(name.url)}
        />
        <CopyRow
          label="Points to"
          value={`${name.address.slice(0, 6)}…${name.address.slice(-6)}`}
          onCopy={() => void copy(name.address)}
        />
      </View>

      <HapticPressable
        accessibilityRole="button"
        accessibilityState={{ busy: release.isPending }}
        disabled={release.isPending}
        onPress={confirmRelease}
        className="mt-6 h-12 items-center justify-center self-center px-4"
      >
        {release.isPending ? (
          <ActivityIndicator color={palette.destructive} />
        ) : (
          <Typography weight="600" className="text-[15px] text-destructive">
            Remove name
          </Typography>
        )}
      </HapticPressable>
    </FeatureScreen>
  );
}

function CopyRow({
  label,
  value,
  onCopy,
}: {
  label: string;
  value: string;
  onCopy: () => void;
}) {
  const palette = usePalette();
  return (
    <HapticPressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}. Copy`}
      onPress={onCopy}
      className="flex-row items-center py-3.5"
    >
      <View className="flex-1">
        <Typography weight="500" className="text-[13px] text-foreground/50">
          {label}
        </Typography>
        <Typography
          weight="600"
          numberOfLines={1}
          className="mt-0.5 text-[15px] text-ink"
        >
          {value}
        </Typography>
      </View>
      <Ionicons name="copy" size={18} color={palette.fg(0.45)} />
    </HapticPressable>
  );
}
