import React, { useEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { PillButton } from "@/components/ui/kit";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { Pop, Rise } from "@/components/ui/motion";
import { useNow } from "@/hooks/useNow";
import { usePalette } from "@/hooks/usePalette";
import { bucketAmount, trackFlow } from "@/utils/analytics";
import { apiClient } from "@/utils/apiClient";
import { copyToClipboard } from "@/utils/clipboard";
import { cn } from "@/utils/cn";
import { displayMoney, usdcAsDollars } from "@/utils/display-money";
import type { FiatOrder } from "@/utils/fiat";
import { formatRawAmountShort } from "@/utils/swap";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;
const DEPOSIT_ENDED = new Set(["completed", "failed", "returned", "expired"]);

function groupAccountNumber(digits: string) {
  return digits.length === 10
    ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`
    : digits;
}

/** The partner sends names like "Paj Inc.(Pay NGN 50,000.00)". */
function tidyAccountName(name: string) {
  return name.replace(/\s*\(/g, " (");
}

/** What the deposit buys: dollars for USDC, the token's own units otherwise. */
export function receivedLabel(order: FiatOrder): string {
  const credit = order.quote.credit;
  if (credit.currency === "USDC" && !("mint" in credit))
    return usdcAsDollars(credit.amountMinor, "down");
  return `${formatRawAmountShort(credit.amountMinor, credit.decimals)} ${credit.currency}`;
}

/**
 * Reports a deposit's outcome once, from the screen that stays mounted while
 * it goes from paying to watching. Only an outcome seen happening here counts,
 * so reopening a finished deposit does not report it twice.
 */
function useDepositOutcome(order: FiatOrder | undefined) {
  const firstStatus = useRef<string | null>(null);
  const reported = useRef(false);
  const status = order?.status;
  const provider = order?.route.provider;
  const toToken = order?.quote.credit.currency;
  const debitMinor = order?.quote.debit.amountMinor;
  useEffect(() => {
    if (!status) return;
    if (firstStatus.current === null) firstStatus.current = status;
    if (reported.current || DEPOSIT_ENDED.has(firstStatus.current)) return;
    if (!DEPOSIT_ENDED.has(status)) return;
    reported.current = true;
    const flow = trackFlow("naira_deposit", {
      rail: "bank",
      provider,
      to_token: toToken,
      amount_bucket: bucketAmount(Number(debitMinor) / 100, "NGN"),
    });
    if (status === "completed") flow.succeeded();
    else flow.failed(status);
  }, [status, provider, toToken, debitMinor]);
}

/**
 * A naira deposit after its order exists: the account to pay while it is
 * waiting, then its progress until the asset lands.
 */
export function NairaOrderStage({
  orderId,
  watching,
  onSent,
  onRestart,
}: {
  orderId: string;
  watching: boolean;
  onSent: () => void;
  onRestart: () => void;
}) {
  const router = useRouter();
  const now = useNow(1000);
  const query = useQuery({
    queryKey: ["fiat", "order", orderId],
    queryFn: () => apiClient.fiatOrder(orderId),
    refetchInterval: (q) =>
      ["completed", "failed", "returned"].includes(q.state.data?.status ?? "")
        ? false
        : 4000,
  });
  const order = query.data;
  useDepositOutcome(order);
  const close = () =>
    router.canGoBack() ? router.back() : router.replace("/(tabs)");

  if (!order) {
    return <FeatureScreen leave="close">{null}</FeatureScreen>;
  }

  const expiresAt = Date.parse(order.instructions.expiresAt ?? "");
  const remaining = Math.max(0, expiresAt - now);
  const moving = order.status !== "awaiting_payment";

  if (!watching && !moving) {
    if (remaining <= 0) {
      return (
        <Outcome
          icon="time-outline"
          title="These details have expired"
          body="Start a new deposit to get fresh bank details. If you already sent the money, it still arrives: keep your bank receipt."
          primary={{ title: "Start a new deposit", onPress: onRestart }}
          secondary={{ title: "Close", onPress: close }}
        />
      );
    }
    return <PayStage order={order} remaining={remaining} onSent={onSent} />;
  }
  const toActivity = () => {
    router.dismissAll();
    router.replace("/(tabs)/history");
  };
  return (
    <WatchStage
      order={order}
      onClose={close}
      onActivity={toActivity}
      onRestart={onRestart}
    />
  );
}

function PayStage({
  order,
  remaining,
  onSent,
}: {
  order: FiatOrder;
  remaining: number;
  onSent: () => void;
}) {
  const palette = usePalette();
  const i = order.instructions;
  const amount = i.transferAmount ?? order.quote.debit;
  const amountLabel = displayMoney("NGN", amount.amountMinor);
  const minutes = Math.floor(remaining / 60_000);
  const seconds = Math.floor((remaining % 60_000) / 1000);
  const urgent = remaining < 5 * 60_000;
  return (
    <FeatureScreen
      leave="close"
      footer={
        <View className="gap-3">
          <Typography
            weight="500"
            accessibilityLabel={`These details expire in ${minutes} minutes`}
            className={cn(
              "text-center text-[13px] tabular-nums",
              urgent ? "text-destructive" : "text-foreground/55"
            )}
          >
            {`Expires in ${minutes}:${String(seconds).padStart(2, "0")}. Paid later? It still arrives.`}
          </Typography>
          <PillButton title="I've sent the money" onPress={onSent} />
        </View>
      }
    >
      <View className="mt-4 items-center">
        <Typography weight="500" className="text-[15px] text-foreground/55">
          Send exactly
        </Typography>
        <HapticPressable
          feedback="none"
          accessibilityRole="button"
          accessibilityLabel={`${amountLabel}. Copy amount`}
          onPress={() =>
            void copyToClipboard(
              String(BigInt(amount.amountMinor) / 100n),
              "amount"
            )
          }
          className="mt-1 flex-row items-center gap-2"
        >
          <Typography
            accessibilityRole="header"
            className="text-center text-[40px] leading-[46px] text-ink"
            style={DISPLAY}
          >
            {amountLabel}
          </Typography>
          <Ionicons name="copy-outline" size={20} color={palette.fg(0.35)} />
        </HapticPressable>
        <Typography
          weight="500"
          className="mt-1 text-center text-[15px] text-foreground/55"
        >
          {`You get ≈ ${receivedLabel(order)}`}
        </Typography>
      </View>

      <View className="mt-8 rounded-2xl border border-foreground/10 bg-card p-5">
        <Typography weight="500" className="text-[13px] text-foreground/55">
          To this account
        </Typography>
        <View className="mt-1 flex-row items-center justify-between gap-3">
          <Typography
            weight="700"
            className="text-[26px] tabular-nums tracking-[0.5px] text-ink"
          >
            {groupAccountNumber(i.accountNumber ?? "")}
          </Typography>
          <PillButton
            title="Copy"
            tone="quiet"
            size="sm"
            onPress={() =>
              void copyToClipboard(i.accountNumber ?? "", "account number")
            }
          />
        </View>
        <Typography
          weight="500"
          numberOfLines={2}
          className="mt-2 text-[14px] leading-[20px] text-foreground/55"
        >
          {`${i.bankName ?? ""} · ${tidyAccountName(i.accountName ?? "")}`}
        </Typography>
      </View>

      <View className="mt-5 flex-row items-start gap-3 px-1">
        <Ionicons name="information-circle" size={18} color={palette.fg(0.4)} />
        <Typography
          weight="500"
          className="flex-1 text-[14px] leading-[20px] text-foreground/55"
        >
          {
            "One transfer from any Nigerian bank app. This account is only for this deposit, so don't save it."
          }
        </Typography>
      </View>
    </FeatureScreen>
  );
}

function stepsFor(order: FiatOrder) {
  const currency = order.quote.credit.currency;
  return [
    { key: "sent", title: "Transfer sent", body: "From your bank app" },
    {
      key: "received",
      title: "Naira received",
      body: "Our partner confirms your transfer",
    },
    {
      key: "landed",
      title:
        currency === "USDC"
          ? "Dollars in your Account"
          : `${currency} in your Account`,
      body: "Ready to spend, send or save",
    },
  ];
}

function WatchStage({
  order,
  onClose,
  onActivity,
  onRestart,
}: {
  order: FiatOrder;
  onClose: () => void;
  /** The deposit carries on after this screen, and Activity is where it is followed. */
  onActivity: () => void;
  onRestart: () => void;
}) {
  const STEPS = useMemo(() => stepsFor(order), [order]);
  const reached = useMemo(() => {
    if (order.status === "completed") return 3;
    if (order.status === "processing") return 2;
    return 1;
  }, [order.status]);

  if (order.status === "failed" || order.status === "returned") {
    return (
      <Outcome
        icon="alert-circle-outline"
        title="This deposit stopped"
        body="Don't send money to those bank details again. If you already sent it, your money is safe: keep your bank receipt and contact support."
        primary={{ title: "Start a new deposit", onPress: onRestart }}
        secondary={{ title: "Close", onPress: onClose }}
      />
    );
  }

  const done = order.status === "completed";
  const checking = order.status === "needs_attention";
  const expiredUnpaid = order.status === "expired";

  return (
    <FeatureScreen
      leave="close"
      onBack={onActivity}
      footer={
        <PillButton
          title={done ? "Done" : "Close"}
          onPress={done ? onActivity : onClose}
        />
      }
    >
      <View className="items-center pt-2">
        <Illustration name="deposit" size={150} />
        <Typography
          accessibilityRole="header"
          className="mt-4 text-center text-[28px] leading-[34px] tracking-[-0.6px] text-ink"
          style={DISPLAY}
        >
          {done
            ? `${"estimated" in order.quote.credit ? "≈ " : ""}${receivedLabel(order)}`
            : displayMoney(
                "NGN",
                (order.instructions.transferAmount ?? order.quote.debit)
                  .amountMinor
              )}
        </Typography>
        <Typography
          weight="500"
          className="mt-2 max-w-[300px] text-center text-[14px] leading-[20px] text-foreground/55"
        >
          {done
            ? "Arrived in your Account."
            : checking
              ? "Our partner is checking this deposit. If you've sent the money it's safe; don't send it again."
              : expiredUnpaid
                ? "We haven't seen your transfer yet. If you sent it, it still arrives."
                : "You can leave this screen. We'll update it the moment your money lands."}
        </Typography>
      </View>

      <View className="mt-8 rounded-[28px] border border-foreground/5 bg-card p-6">
        {STEPS.map((step, index) => {
          const complete = index < reached || done;
          const active = index === reached && !done;
          return (
            <View
              key={step.key}
              accessible
              accessibilityLabel={`${step.title}, ${complete ? "done" : active ? "in progress" : "not yet"}`}
              className="flex-row gap-4"
            >
              <View className="items-center">
                <View
                  className={cn(
                    "size-7 items-center justify-center rounded-full",
                    complete
                      ? "bg-success"
                      : active
                        ? "border-2 border-ink"
                        : "border-2 border-foreground/15"
                  )}
                >
                  {complete ? (
                    <Ionicons name="checkmark" size={16} color="white" />
                  ) : null}
                </View>
                {index < STEPS.length - 1 ? (
                  <View
                    className={cn(
                      "my-1 w-0.5 flex-1",
                      complete ? "bg-success" : "bg-foreground/10"
                    )}
                  />
                ) : null}
              </View>
              <View
                className={cn("flex-1", index < STEPS.length - 1 && "pb-6")}
              >
                <Typography
                  weight="600"
                  className={cn(
                    "text-[15px]",
                    complete || active ? "text-ink" : "text-foreground/35"
                  )}
                >
                  {step.title}
                </Typography>
                <Typography
                  weight="500"
                  className="mt-0.5 text-[13px] text-foreground/60"
                >
                  {step.body}
                </Typography>
              </View>
            </View>
          );
        })}
      </View>
    </FeatureScreen>
  );
}

function Outcome({
  icon,
  title,
  body,
  primary,
  secondary,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  body: string;
  primary: { title: string; onPress: () => void };
  secondary: { title: string; onPress: () => void };
}) {
  const palette = usePalette();
  return (
    <FeatureScreen
      leave="close"
      scroll={false}
      footer={
        <View className="gap-3">
          <PillButton title={primary.title} onPress={primary.onPress} />
          <PillButton
            title={secondary.title}
            tone="quiet"
            onPress={secondary.onPress}
          />
        </View>
      }
    >
      <View className="flex-1 items-center justify-center pb-16">
        <Pop haptic="warning">
          <View className="size-16 items-center justify-center rounded-full bg-foreground/[0.05]">
            <Ionicons name={icon} size={30} color={palette.ink} />
          </View>
        </Pop>
        <Rise index={2}>
          <Typography
            accessibilityRole="header"
            weight="700"
            className="mt-6 text-center text-[26px] leading-[32px] tracking-[-0.5px] text-ink"
          >
            {title}
          </Typography>
        </Rise>
        <Rise index={3}>
          <Typography
            weight="500"
            className="mt-2 max-w-[310px] text-center text-[14px] leading-[20px] text-foreground/55"
          >
            {body}
          </Typography>
        </Rise>
      </View>
    </FeatureScreen>
  );
}
