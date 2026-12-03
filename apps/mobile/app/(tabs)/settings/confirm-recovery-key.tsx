import { GlassButton } from "@/components/ui/atoms/Glass";
import { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { ScreenLayout } from "@/components/ui/layout";
import { Typography } from "@/components/ui/atoms/Typography";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { useAccount } from "@/hooks/useAccount";
import { useRecoveryChange } from "@/hooks/useRecoveryChange";
import {
  useAddRecoveryEmail,
  useAddRecoveryWallet,
  useRotateContactEmail,
} from "@/hooks/useRecoveryKeys";
import { truncateAddress } from "@/utils/helper";
import { usePalette } from "@/hooks/usePalette";
import { analytics, trackFlow } from "@/utils/analytics";

/**
 * Last look before the key is staged, and the two signatures that stage it.
 *
 * The wait is stated here rather than after the fact. Adding a recovery key is
 * a settings change, so it serves out the time lock before it protects
 * anything, and a Consumer who was not told that would believe they were
 * covered a day early. A contact address change is the same change with a
 * key going out as well as one coming in, and the same day of waiting.
 */
export default function ConfirmRecoveryKeyScreen() {
  const palette = usePalette();
  // One screen for both channels and for the address change: the review, the
  // two signatures and the wait are identical, and only the card differs.
  const { address, email, grantId, intent, current } = useLocalSearchParams<{
    address?: string;
    email?: string;
    grantId?: string;
    intent?: "change";
    current?: string;
  }>();
  const changing = intent === "change";
  const { data: account } = useAccount();
  const addWallet = useAddRecoveryWallet();
  const addEmail = useAddRecoveryEmail();
  const rotateEmail = useRotateContactEmail();
  const change = useRecoveryChange();
  const [error, setError] = useState<string | null>(null);
  const [activeAt, setActiveAt] = useState<string | null>(null);

  const busy =
    addWallet.isPending ||
    addEmail.isPending ||
    rotateEmail.isPending ||
    change.isPending;

  const confirm = async () => {
    // Never silently: the button looks live, and a tap that does nothing reads
    // as a broken screen rather than as "the Account has not loaded yet".
    if (!account) {
      setError("Your account is still loading. Try again in a moment.");
      return;
    }
    setError(null);
    const flow = trackFlow("recovery_change", {
      rail: email ? (changing ? "email_change" : "email") : "wallet",
    });
    try {
      if (email && grantId && changing) {
        await rotateEmail.mutateAsync({ email, grantId });
      } else if (email && grantId) {
        await addEmail.mutateAsync({ email, grantId });
      } else if (address) {
        await addWallet.mutateAsync(address);
      } else {
        return;
      }
      flow.submitted();
      const outcome = await change.mutateAsync(account);
      flow.succeeded({ step: outcome.finished ? "executed" : "staged" });
      if (!changing) {
        analytics.track("recovery_method_added", {
          kind: email ? "email" : "wallet",
        });
      }
      setActiveAt(outcome.waitingUntil);
    } catch (err) {
      flow.failed(err);
      setError(
        err instanceof Error
          ? err.message
          : changing
            ? "Could not change the email."
            : "Could not add the key."
      );
    }
  };

  if (activeAt !== null) {
    return (
      <ScreenLayout>
        <View className="flex-1 px-3">
          <View className="flex-1 items-center justify-center">
            <View className="size-16 items-center justify-center rounded-3xl bg-primary">
              <Ionicons
                name="time-outline"
                size={30}
                color={palette.primaryForeground}
              />
            </View>
            <Typography weight="700" className="mt-6 text-3xl text-foreground">
              {changing ? "Email change started" : "Recovery Key added"}
            </Typography>
            <Typography
              weight="500"
              className="mt-3 text-center text-base leading-6 text-foreground/40"
            >
              {changing
                ? `The new address takes over on ${when(activeAt)}. Until then your current address stays on your account, and you can cancel any time before.`
                : `It becomes active on ${when(activeAt)}. Nothing about your account changes until then, and you can cancel it any time before.`}
            </Typography>
          </View>

          <HapticPressable
            // Back to the Keys & Recovery this flow started from, not a
            // second copy stacked on top: from a copy, going back would walk
            // into this finished flow again.
            onPress={() =>
              router.dismissTo("/settings/keys-and-recovery" as never)
            }
            className="h-14 items-center justify-center rounded-full bg-primary"
          >
            <Typography
              weight="700"
              className="text-[15px] text-primary-foreground"
            >
              Done
            </Typography>
          </HapticPressable>
        </View>
      </ScreenLayout>
    );
  }

  return (
    <ScreenLayout>
      <View className="flex-1 px-3">
        <GlassButton
          radius={999}
          onPress={() => router.back()}
          disabled={busy}
          className="size-10 items-center justify-center rounded-full"
          fallbackClassName="border border-foreground/[0.08] bg-card"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={20} color={palette.foreground} />
        </GlassButton>

        <Typography
          weight="700"
          className="mt-8 text-5xl leading-[44px] text-foreground"
        >
          {changing ? "Change\nemail" : "Add\nRecovery Key"}
        </Typography>

        <Typography
          weight="500"
          className="mt-6 text-lg leading-7 text-foreground"
        >
          {changing
            ? "Please review the new address below\nand confirm to finish."
            : "Please review your new key below\nand confirm to finish."}
        </Typography>

        <View className="mt-8 rounded-3xl bg-foreground/[0.03] p-5">
          <Typography weight="600" className="text-[15px] text-foreground">
            {email ? "Email" : "Crypto wallet"}
          </Typography>
          <Typography
            weight="500"
            className="mt-4 text-[15px] text-foreground/40"
          >
            {email ?? truncateAddress(String(address ?? ""), 6, 6)}
          </Typography>
          {changing && current && (
            <Typography
              weight="500"
              className="mt-2 text-[13px] text-foreground/30"
              numberOfLines={1}
            >
              Replaces {current}
            </Typography>
          )}
        </View>

        <Typography
          weight="400"
          className="mt-5 text-[12px] leading-[18px] text-foreground/40"
        >
          {changing
            ? "Both Active Keys approve this, then a one day security delay before the new address takes over. Until then the current one stays on your account."
            : "Both Active Keys approve this, then a one day security delay before the key becomes active."}
        </Typography>

        {error && (
          <Typography weight="500" className="mt-4 text-sm text-destructive">
            {error}
          </Typography>
        )}

        <View className="flex-1" />

        <HapticPressable
          onPress={confirm}
          disabled={busy || !account}
          className={`h-14 flex-row items-center justify-center gap-3 rounded-full ${
            busy || !account ? "bg-foreground/10" : "bg-primary"
          }`}
        >
          {busy && <ActivityIndicator size="small" color={palette.fg(0.25)} />}
          <Typography
            weight="700"
            className={`text-lg ${busy || !account ? "text-foreground/30" : "text-primary-foreground"}`}
          >
            {busy
              ? "Approving on this device"
              : changing
                ? "Change email"
                : "Add Recovery Key"}
          </Typography>
        </HapticPressable>
      </View>
    </ScreenLayout>
  );
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  });
}
