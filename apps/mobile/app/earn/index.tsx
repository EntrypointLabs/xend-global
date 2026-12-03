import React, { useState } from "react";
import { Image, Platform, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { useFeature } from "@/hooks/useFeature";
import { usePalette } from "@/hooks/usePalette";
import { earnDepositLimit } from "@/utils/earn";
import { SEED_DEMO } from "@/utils/devSeed";
import BalanceView from "@/components/BalanceView";
import { Typography } from "@/components/ui/atoms/Typography";
import { ScreenLayout } from "@/components/ui/layout";
import {
  useEarnHeadlineApy,
  useEarnProducts,
  useEarnPosition,
} from "@/hooks/useEarn";
import { GlassButton } from "@/components/ui/atoms/Glass";
import { markGuideSeen, useGuideSeen } from "@/utils/guides";
import { AttentionRing } from "@/components/ui/motion";

import { EarnActionBar } from "@/components/earn/EarnActionBar";
import { EarnFlow, type EarnFlowState } from "@/components/earn/EarnFlow";
import { EarnGuide } from "@/components/earn/EarnGuide";
import { PositionRow, ProductCard } from "@/components/earn/EarnProductRows";
import { useBalances } from "@/hooks/useBalances";

/** The violet of the Earn mark, which the pointer towards its guide wears. */
const EARN_VIOLET = "#8B3CF7";

/** Vault-owned lending positions and the reference deposit/discovery flow. */
export default function EarnScreen() {
  const router = useRouter();
  const depositsEnabled = useFeature("earnDeposits");
  const [flow, setFlow] = useState<EarnFlowState | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const guideNudgesEnabled = useFeature("guideNudges");
  const guideUnseen = useGuideSeen("earn") === false;
  const [depositAfterGuide, setDepositAfterGuide] = useState(false);
  const headlineApy = useEarnHeadlineApy();
  const palette = usePalette();

  const closeGuide = (startEarning: boolean) => {
    setGuideOpen(false);
    // iOS drops a modal opened while another is still leaving, so the deposit
    // sheet waits for the guide's dismissal there.
    if (!startEarning) return;
    if (Platform.OS === "ios") setDepositAfterGuide(true);
    else setFlow({ step: "choose" });
  };
  const { products } = useEarnProducts();
  const balances = useBalances();
  const {
    balance,
    positionsRead,
    depositableMinor,
    hasExternalReceipts,
    withdrawableBalances,
    canWithdraw,
    balanceDisplay,
    apyDisplay,
    lifetimeEarned,
    lastSevenDays,
  } = useEarnPosition();
  // A token that could not be priced still holds a position.
  const held = products.filter(
    (p) =>
      (p.position ?? 0) >= 0.01 ||
      (p.position === null && p.assets.some((a) => (a.position ?? 0) > 0))
  );
  const earning = apyDisplay !== "—" && balance !== null && balance > 0;
  const others = products.filter((p) => !held.includes(p));

  return (
    <ScreenLayout>
      <View className="flex-row items-center gap-3">
        <Image
          source={require("@/assets/icons/earn.png")}
          className="h-9 w-9 rounded-xl"
        />
        <Typography variant="title2" weight="600" className="flex-1">
          Earn
        </Typography>
        <AttentionRing
          active={guideNudgesEnabled && guideUnseen}
          color={EARN_VIOLET}
        >
          <GlassButton
            radius={999}
            accessibilityRole="button"
            accessibilityLabel="How Earn works"
            hitSlop={8}
            onPress={() => {
              setGuideOpen(true);
              void markGuideSeen("earn");
            }}
            className="h-9 flex-row items-center gap-1 rounded-full pl-2.5 pr-3.5"
            fallbackClassName="bg-foreground/[0.05]"
          >
            <Ionicons name="help" size={15} color={palette.fg(0.7)} />
            <Typography weight="600" className="text-[13px] text-foreground/70">
              How it works
            </Typography>
          </GlassButton>
        </AttentionRing>
      </View>

      <View className="mt-6">
        <View className="flex-row items-center gap-2">
          <Typography variant="body" className="text-foreground/40">
            Balance
          </Typography>
          <Typography variant="body" className="text-foreground/20">
            •
          </Typography>
          <Typography
            variant="body"
            weight={earning ? "600" : undefined}
            className={earning ? "text-success" : "text-foreground/40"}
          >
            {apyDisplay === "—" ? "APY unavailable" : `${apyDisplay} APY`}
          </Typography>
        </View>
        {balanceDisplay === "—" ? (
          <Typography variant="h3" weight="700">
            —
          </Typography>
        ) : (
          <BalanceView variant="h3" weight="700" amount={balanceDisplay} />
        )}
      </View>

      <View className="mt-6 flex-row gap-3">
        <StatCard
          icon="sparkles"
          label="Lifetime Earned"
          amount={lifetimeEarned}
        />
        <StatCard icon="calendar" label="Last 7D" amount={lastSevenDays} />
      </View>

      <ScrollView
        className="mt-8 flex-1"
        contentContainerClassName="pb-28"
        showsVerticalScrollIndicator={false}
      >
        {held.length > 0 && (
          <>
            <SectionTitle>Current positions</SectionTitle>
            <View className="mb-8 gap-2">
              {held.map((product) => (
                <PositionRow
                  key={product.id}
                  product={product}
                  onPress={() => router.push(`/earn/${product.id}`)}
                />
              ))}
            </View>
          </>
        )}
        {others.length > 0 && (
          <>
            <SectionTitle>
              {held.length > 0 ? "Other products" : "Available products"}
            </SectionTitle>
            <View className="gap-3">
              {others.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  onPress={() =>
                    setFlow({ step: "info", productId: product.id })
                  }
                />
              ))}
            </View>
          </>
        )}
      </ScrollView>

      <EarnActionBar
        hidden={!!flow}
        canWithdraw={Object.values(canWithdraw).some(Boolean)}
        onDeposit={() => setFlow({ step: "choose" })}
        onWithdraw={() => {
          const withdrawable = products.filter((p) => canWithdraw[p.id]);
          setFlow(
            withdrawable.length === 1
              ? { step: "withdraw", productId: withdrawable[0].id }
              : { step: "choose-withdraw" }
          );
        }}
      />

      {hasExternalReceipts && (
        <Typography variant="caption" className="mb-3 text-foreground/40">
          Some of your balance is not available to withdraw in the app yet.
        </Typography>
      )}

      <EarnGuide
        visible={guideOpen}
        apy={headlineApy}
        canDeposit={depositsEnabled}
        onClose={closeGuide}
        onDismissed={() => {
          if (!depositAfterGuide) return;
          setDepositAfterGuide(false);
          setFlow({ step: "choose" });
        }}
      />

      <EarnFlow
        flow={flow}
        products={products}
        available={
          SEED_DEMO
            ? Math.floor(balances.usdc * 100) / 100
            : earnDepositLimit(depositableMinor)
        }
        positionBalances={withdrawableBalances}
        balanceReady={
          flow?.step === "withdraw"
            ? positionsRead
            : SEED_DEMO
              ? !balances.isLoading && !balances.isError
              : depositableMinor !== null
        }
        depositsEnabled={depositsEnabled}
        onChange={setFlow}
      />
    </ScreenLayout>
  );
}

function SectionTitle({ children }: { children: string }) {
  return (
    <Typography variant="body" weight="600" className="mb-3">
      {children}
    </Typography>
  );
}

function StatCard({
  icon,
  label,
  amount,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  amount: string;
}) {
  const palette = usePalette();
  return (
    <View className="flex-1 gap-6 rounded-2xl bg-foreground/[0.03] px-4 py-4">
      <View className="flex-row items-center gap-2">
        <Ionicons name={icon} size={15} color={palette.fg(0.75)} />
        <Typography variant="body" weight="600">
          {label}
        </Typography>
      </View>
      {amount === "—" ? (
        <Typography variant="title2" className="text-foreground/30">
          Unavailable
        </Typography>
      ) : (
        <BalanceView variant="title2" weight="600" amount={amount} />
      )}
    </View>
  );
}
