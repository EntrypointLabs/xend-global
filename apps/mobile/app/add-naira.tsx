import React, { useEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import * as Crypto from "expo-crypto";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Typography } from "@/components/ui/atoms/Typography";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { PillButton, Footnote } from "@/components/ui/kit";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { useAuth } from "@/contexts/AuthContext";
import { NairaOrderStage } from "@/components/ui/organisms/naira/NairaOrderStages";
import { apiClient } from "@/utils/apiClient";
import { displayMoney, usdcAsDollars } from "@/utils/display-money";
import {
  fiatErrorCode,
  fiatErrorMessage,
  nairaAllowanceKnown,
  nairaLimitState,
  type FiatOrder,
} from "@/utils/fiat";
import { cn } from "@/utils/cn";
import { bucketAmount, trackFlow } from "@/utils/analytics";

const PRESETS = [5_000, 10_000, 20_000, 50_000];
const MIN_NAIRA = 100;
const ROUTE_ID = "paj:ngn-usdc";
// The deposit account stays open at the partner for three days after the app
// stops showing it, so a late transfer still lands.
const LATE_WINDOW_MS = 72 * 60 * 60 * 1000;
const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;
const DEPOSIT_FLOW = { rail: "bank", provider: "paj", to_token: "USDC" };

type Stage =
  | { kind: "amount" }
  | { kind: "pay"; orderId: string }
  | { kind: "watch"; orderId: string };

const naira = (whole: number) => displayMoney("NGN", String(whole * 100));

/** The deposit to pick back up when the screen opens again, if any. */
function resumable(orders: FiatOrder[]): Stage | null {
  const live = orders.find(
    (o) =>
      o.route.id === ROUTE_ID &&
      Date.parse(o.createdAt) + LATE_WINDOW_MS > Date.now() &&
      ["awaiting_payment", "processing", "needs_attention"].includes(o.status)
  );
  if (!live) return null;
  const showing =
    live.status === "awaiting_payment" &&
    Date.parse(live.instructions.expiresAt ?? "") > Date.now();
  return showing
    ? { kind: "pay", orderId: live.id }
    : live.status === "awaiting_payment"
      ? null
      : { kind: "watch", orderId: live.id };
}

/**
 * Add money by bank transfer. The partner opens a bank account for this one
 * deposit; the Consumer pays the exact amount from any bank app and the USDC
 * arrives in their Account.
 */
export default function AddNairaScreen() {
  const { isAuthenticated } = useAuth();
  const ordersQuery = useQuery({
    queryKey: ["fiat", "orders"],
    queryFn: () => apiClient.fiatOrders(),
    enabled: isAuthenticated === true,
  });
  const [stage, setStage] = useState<Stage | null>(null);

  useEffect(() => {
    // A cached list can still show a deposit as in flight after it finished,
    // which would reopen its tracker instead of a fresh form.
    if (stage || !ordersQuery.isFetchedAfterMount) return;
    setStage(resumable(ordersQuery.data?.orders ?? []) ?? { kind: "amount" });
  }, [stage, ordersQuery.isFetchedAfterMount, ordersQuery.data]);

  if (!stage) return <FeatureScreen leave="close">{null}</FeatureScreen>;
  if (stage.kind === "amount")
    return (
      <AmountStage onOrder={(id) => setStage({ kind: "pay", orderId: id })} />
    );
  return (
    <NairaOrderStage
      orderId={stage.orderId}
      watching={stage.kind === "watch"}
      onSent={() => setStage({ kind: "watch", orderId: stage.orderId })}
      onRestart={() => setStage({ kind: "amount" })}
    />
  );
}

function AmountStage({ onOrder }: { onOrder: (orderId: string) => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const amountInput = useRef<TextInput>(null);
  const [typed, setTyped] = useState("");
  const [debounced, setDebounced] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount = Number(typed || "0");
  const size = amountSize(typed.length);

  useEffect(() => {
    trackFlow("naira_deposit", DEPOSIT_FLOW).started();
  }, []);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(amount), 450);
    return () => clearTimeout(id);
  }, [amount]);

  const limits = useQuery({
    queryKey: ["fiat", "limits"],
    queryFn: () => apiClient.fiatLimits(),
  });
  const quote = useQuery({
    queryKey: ["fiat", "quote", ROUTE_ID, debounced],
    queryFn: () => apiClient.fiatQuote(ROUTE_ID, String(debounced * 100)),
    enabled: debounced >= MIN_NAIRA,
    staleTime: 60_000,
    placeholderData: (previous) => previous,
  });

  const left = limits.data ? nairaAllowanceKnown(limits.data, "receive") : null;
  const verified = limits.data?.verified === true;
  const limitState = limits.data
    ? nairaLimitState(limits.data, "receive", BigInt(amount * 100))
    : "ok";
  const overLimit = limitState === "verify";
  const reached = limitState === "reached";
  const estimate =
    quote.data && amount === debounced
      ? usdcAsDollars(quote.data.credit.amountMinor, "down")
      : null;

  const start = async () => {
    if (busy) return;
    if (overLimit) {
      router.push("/verify-identity");
      return;
    }
    if (reached) return;
    setBusy(true);
    setError(null);
    const flow = trackFlow("naira_deposit", {
      ...DEPOSIT_FLOW,
      amount_bucket: bucketAmount(amount, "NGN"),
    });
    try {
      // A fresh quote at the moment of asking: a preview may be minutes old.
      const fresh = await apiClient.fiatQuote(ROUTE_ID, String(amount * 100));
      if (fresh.verification?.verificationRequired) {
        flow.failed("verification_required");
        router.push("/verify-identity");
        return;
      }
      flow.submitted();
      const order = await apiClient.fiatCreateOrder(
        fresh.id,
        Crypto.randomUUID(),
        {}
      );
      void queryClient.invalidateQueries({ queryKey: ["fiat"] });
      onOrder(order.id);
    } catch (err) {
      if (fiatErrorCode(err) === "VERIFICATION_REQUIRED") {
        flow.failed("verification_required");
        router.push("/verify-identity");
        return;
      }
      flow.failed(fiatErrorCode(err) ?? err);
      setError(
        fiatErrorMessage(err) ??
          "We couldn't set up your deposit. Nothing was charged. Try again."
      );
    } finally {
      setBusy(false);
    }
  };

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
            title={
              overLimit ? `Verify to add ${naira(amount)}` : "Get bank details"
            }
            disabled={amount < MIN_NAIRA || reached}
            loading={busy}
            onPress={() => void start()}
          />
        </View>
      }
    >
      <View className="overflow-hidden rounded-[28px] bg-muted px-6 pb-5 pt-7">
        <Typography
          accessibilityRole="header"
          className="text-[34px] uppercase leading-[34px] tracking-[-1px] text-ink"
          style={DISPLAY}
        >
          Add naira
        </Typography>
        <Typography
          weight="500"
          className="mt-2 max-w-[220px] text-[14px] leading-[20px] text-foreground/55"
        >
          Pay from any Nigerian bank. It lands as dollars in your Account.
        </Typography>
        <View className="absolute -bottom-3 -right-3">
          <Illustration name="deposit" size={150} />
        </View>
        <View className="h-16" />
      </View>

      <Typography weight="500" className="mt-7 text-[14px] text-foreground/60">
        You send
      </Typography>
      <HapticPressable
        feedback="none"
        accessible={false}
        onPress={() => amountInput.current?.focus()}
        className="mt-1 flex-row items-center"
      >
        <Typography
          className={cn(size.text, typed ? "text-ink" : "text-foreground/20")}
          style={DISPLAY}
        >
          ₦
        </Typography>
        <View className="ml-1 h-[72px] flex-1 justify-center">
          {/* iOS draws a native placeholder this large with a clipped top, so
              the empty state is drawn here in the same type as the ₦. */}
          {typed ? null : (
            <Typography
              pointerEvents="none"
              className="absolute left-0 text-[52px] leading-[60px] text-foreground/20"
              style={DISPLAY}
            >
              0
            </Typography>
          )}
          <TextInput
            ref={amountInput}
            value={typed ? Number(typed).toLocaleString("en-NG") : ""}
            onChangeText={(text) => {
              setError(null);
              setTyped(text.replace(/\D/g, "").replace(/^0+/, "").slice(0, 9));
            }}
            keyboardType="number-pad"
            accessibilityLabel="Amount in naira"
            accessibilityHint="Or pick an amount below"
            className={cn("h-[72px] py-0 text-ink", size.input)}
            style={DISPLAY}
          />
        </View>
      </HapticPressable>

      <View className="mt-3 flex-row flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <HapticPressable
            key={preset}
            accessibilityRole="button"
            accessibilityLabel={`Add ${naira(preset)}`}
            accessibilityState={{ selected: amount === preset }}
            onPress={() => {
              setError(null);
              setTyped(String(preset));
            }}
            className={cn(
              "h-10 items-center justify-center rounded-full px-4",
              amount === preset ? "bg-primary" : "bg-foreground/[0.05]"
            )}
          >
            <Typography
              weight="600"
              className={cn(
                "text-[14px]",
                amount === preset ? "text-primary-foreground" : "text-ink"
              )}
            >
              {naira(preset).replace(".00", "")}
            </Typography>
          </HapticPressable>
        ))}
      </View>

      <View className="mt-7 gap-4 border-t border-foreground/[0.08] pt-5">
        <Row
          label="You get"
          value={
            amount < MIN_NAIRA
              ? "$0.00"
              : estimate
                ? `≈ ${estimate}`
                : "Checking the rate…"
          }
        />
        {verified ? (
          <Row
            label="Left today"
            value={
              left !== null
                ? displayMoney("NGN", left.toString())
                : limits.data
                  ? "Raised"
                  : "Checking…"
            }
          />
        ) : (
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="Verify your identity to raise your limit"
            onPress={() => router.push("/verify-identity")}
            className="flex-row items-center justify-between"
          >
            <Typography weight="500" className="text-[15px] text-foreground/60">
              Left today
            </Typography>
            <View className="flex-row items-center gap-1.5">
              <Typography
                weight="600"
                className={cn(
                  "text-[15px] tabular-nums",
                  overLimit || reached ? "text-destructive" : "text-ink"
                )}
              >
                {left === null
                  ? "Checking…"
                  : displayMoney("NGN", left.toString())}
              </Typography>
              <Typography weight="600" className="text-[15px] text-info">
                Raise
              </Typography>
            </View>
          </HapticPressable>
        )}
      </View>
      {overLimit && limits.data ? (
        <Footnote className="mt-4">
          {`Without verification you can add up to ${nairaCap(limits.data.unverifiedLimitMinor ?? limits.data.limitMinor)} in any 24 hours. Verifying with your BVN takes a minute${limits.data.verifiedLimitMinor ? ` and raises it to ${nairaCap(limits.data.verifiedLimitMinor)}` : ""}.`}
        </Footnote>
      ) : reached && left !== null && limits.data ? (
        <Footnote tone="error" className="mt-4">
          {verified || !limits.data.verifiedLimitMinor
            ? `That's more than the ${displayMoney("NGN", left.toString())} you can add today. Room comes back as the 24 hours pass.`
            : `That's more than the ${nairaCap(limits.data.verifiedLimitMinor)} anyone can add in 24 hours, even after verifying.`}
        </Footnote>
      ) : null}
    </FeatureScreen>
  );
}

/** A cap in whole naira, as people say it: ₦5,000,000. */
function nairaCap(minor: string): string {
  return displayMoney("NGN", minor).replace(/\.00$/, "");
}

/** Steps the display type down so a long amount stays on one line. */
function amountSize(digits: number) {
  if (digits > 7)
    return { text: "text-[34px] leading-[40px]", input: "text-[34px]" };
  if (digits > 5)
    return { text: "text-[42px] leading-[50px]", input: "text-[42px]" };
  return { text: "text-[52px] leading-[60px]", input: "text-[52px]" };
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-row items-center justify-between">
      <Typography weight="500" className="text-[15px] text-foreground/60">
        {label}
      </Typography>
      <Typography weight="600" className="text-[15px] tabular-nums text-ink">
        {value}
      </Typography>
    </View>
  );
}
