import React, { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Ionicons } from "@expo/vector-icons";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import {
  ACCOUNT_NUMBER_LENGTH,
  type BankRecipient,
  extractAccountNumber,
  isAccountNumber,
} from "@/components/ui/organisms/send/bankAccount";
import { BankLogo } from "@/components/ui/organisms/send/BankLogo";
import { BankSearchSheet } from "@/components/ui/organisms/send/BankSearchSheet";
import { usePalette } from "@/hooks/usePalette";
import { apiClient, apiErrorMessage, apiErrorStatus } from "@/utils/apiClient";
import { BankAccountNotFoundError, type Bank } from "@/utils/bank-directory";
import { withSystemPrompt } from "@/utils/systemPrompt";
import { useSwapPair } from "@/utils/swapPair";
import { formatRawAmountShort } from "@/utils/swap";

type Check =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "found"; recipient: BankRecipient }
  | { state: "failed"; message: string; retryable: boolean };

const BANK_LIST_STALE_MS = 6 * 60 * 60 * 1000;

function failure(error: unknown, bankName: string) {
  if (error instanceof BankAccountNotFoundError)
    return {
      message: `No account with this number at ${bankName}.`,
      retryable: false,
    };
  if (apiErrorStatus(error) === 429)
    return {
      message:
        apiErrorMessage(error) ??
        "Too many checks. Try again in a few minutes.",
      retryable: false,
    };
  return {
    message: `We couldn't reach ${bankName}. Try again or pick another bank.`,
    retryable: true,
  };
}

/** "Paycom (Opay)" reads as Opay; the legal suffixes are noise in a chip. */
function shortBankName(name: string) {
  const brand = name.match(/\(([^)]+)\)/)?.[1];
  return (brand ?? name)
    .replace(/\(.*?\)/g, "")
    .replace(/\b(Microfinance Bank|MFB|Bank of Nigeria|Plc|Limited)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The account a sale pays into, asked for in Swap's own layout. */
export default function SwapPayoutBank() {
  const router = useRouter();
  const palette = usePalette();
  const { amountRaw, naira } = useLocalSearchParams<{
    amountRaw: string;
    naira: string;
  }>();
  const { pay } = useSwapPair();
  const inputRef = useRef<TextInput>(null);
  const searchRef = useRef<BottomSheetModal>(null);
  const [accountNumber, setAccountNumber] = useState("");
  const [bank, setBank] = useState<Bank | null>(null);
  const [check, setCheck] = useState<Check>({ state: "idle" });
  const checkId = useRef(0);
  const isComplete = isAccountNumber(accountNumber);

  const banksQuery = useQuery({
    queryKey: ["fiat", "payout-banks"],
    queryFn: () => apiClient.payoutBanks(),
    staleTime: BANK_LIST_STALE_MS,
    gcTime: BANK_LIST_STALE_MS,
  });
  const candidatesQuery = useQuery({
    queryKey: ["fiat", "payout-banks", "candidates", accountNumber],
    queryFn: () => apiClient.payoutBankCandidates(accountNumber),
    enabled: isComplete && !bank,
    staleTime: BANK_LIST_STALE_MS,
  });
  const suggestions = useMemo(
    () => (candidatesQuery.data ?? []).slice(0, 3),
    [candidatesQuery.data]
  );

  const lookUp = async (number: string, picked: Bank) => {
    const id = ++checkId.current;
    setCheck({ state: "checking" });
    try {
      const { accountName } = await apiClient.payoutAccountLookup(
        picked.code,
        number
      );
      if (id !== checkId.current) return;
      setCheck({
        state: "found",
        recipient: {
          accountNumber: number,
          bankCode: picked.code,
          bankName: picked.name,
          accountName: accountName ?? "Account holder",
          logoKey: picked.logoKey ?? null,
        },
      });
    } catch (error) {
      if (id !== checkId.current) return;
      setCheck({ state: "failed", ...failure(error, picked.name) });
    }
  };

  const chooseBank = (picked: Bank) => {
    setBank(picked);
    if (isComplete) void lookUp(accountNumber, picked);
  };

  const changeNumber = (next: string) => {
    if (next === accountNumber) return;
    checkId.current += 1;
    setCheck({ state: "idle" });
    setAccountNumber(next);
    if (!isAccountNumber(next)) return;
    Keyboard.dismiss();
    if (bank) void lookUp(next, bank);
  };

  const paste = async () => {
    const text = await withSystemPrompt(() => Clipboard.getStringAsync());
    const pasted = text ? extractAccountNumber(text) : null;
    if (pasted) changeNumber(pasted);
  };

  const openSearch = () => {
    Keyboard.dismiss();
    searchRef.current?.present();
  };

  const found = check.state === "found" ? check.recipient : null;
  const canRetry =
    check.state === "failed" && check.retryable && isComplete && !!bank;

  const proceed = () => {
    if (!found) return;
    router.push({
      pathname: "/swap/payout",
      params: {
        amountRaw,
        bankCode: found.bankCode,
        bankName: found.bankName,
        accountNumber: found.accountNumber,
        accountName: found.accountName,
      },
    });
  };

  return (
    <FeatureScreen
      leave="back"
      avoidKeyboard
      footer={
        canRetry && bank ? (
          <PillButton
            title="Try again"
            onPress={() => void lookUp(accountNumber, bank)}
          />
        ) : (
          <PillButton title="Continue" disabled={!found} onPress={proceed} />
        )
      }
    >
      <Typography
        accessibilityRole="header"
        variant="h5"
        weight="700"
        className="mt-2 tracking-[-0.4px] text-ink"
      >
        Where should the naira go?
      </Typography>
      <Typography variant="title2" className="mt-1 text-foreground/55">
        {`${formatRawAmountShort(amountRaw ?? "0", pay.decimals)} ${pay.symbol} for ≈ ₦${naira}`}
      </Typography>

      <Typography variant="body" weight="600" className="mb-2 mt-10">
        Account number
      </Typography>
      <View className="flex-row items-center gap-3">
        <TextInput
          ref={inputRef}
          autoFocus
          className="flex-1 py-1 font-inter-semibold text-[32px] tabular-nums tracking-[1px] text-ink"
          placeholder="0123456789"
          placeholderTextColor={palette.fg(0.2)}
          keyboardAppearance={palette.dark ? "dark" : "light"}
          value={accountNumber}
          onChangeText={(text) =>
            changeNumber(
              text.replace(/\D/g, "").slice(0, ACCOUNT_NUMBER_LENGTH)
            )
          }
          keyboardType="number-pad"
          maxLength={ACCOUNT_NUMBER_LENGTH}
          autoCorrect={false}
          accessibilityLabel="Account number"
        />
        {accountNumber ? (
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="Clear account number"
            hitSlop={10}
            onPress={() => {
              changeNumber("");
              inputRef.current?.focus();
            }}
          >
            <Ionicons name="close-circle" size={22} color={palette.fg(0.25)} />
          </HapticPressable>
        ) : (
          <HapticPressable
            accessibilityRole="button"
            feedback="selection"
            onPress={() => void paste()}
            className="rounded-full bg-foreground/[0.04] px-4 py-2.5"
          >
            <Typography variant="title2" weight="600">
              Paste
            </Typography>
          </HapticPressable>
        )}
      </View>

      <View className="my-5 h-px bg-foreground/10" />

      <Typography variant="body" weight="600" className="mb-2">
        Bank
      </Typography>
      {bank ? (
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel={`${bank.name}. Change bank`}
          feedback="selection"
          onPress={openSearch}
          className="flex-row items-center gap-3 self-start rounded-full bg-foreground/[0.04] py-2 pl-2 pr-3"
        >
          <BankLogo name={bank.name} logoKey={bank.logoKey} size="sm" />
          <Typography
            variant="title2"
            weight="600"
            numberOfLines={1}
            className="shrink"
          >
            {shortBankName(bank.name)}
          </Typography>
          <Ionicons name="chevron-forward" size={16} color={palette.fg(0.4)} />
        </HapticPressable>
      ) : isComplete && candidatesQuery.isLoading ? (
        <View className="h-11 flex-row items-center gap-2">
          <ActivityIndicator size="small" color={palette.fg(0.35)} />
          <Typography variant="title2" className="text-foreground/55">
            Finding the bank…
          </Typography>
        </View>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          {isComplete
            ? suggestions.map((suggested) => (
                <HapticPressable
                  key={suggested.code}
                  accessibilityRole="button"
                  accessibilityLabel={suggested.name}
                  feedback="selection"
                  onPress={() => chooseBank(suggested)}
                  className="h-11 flex-row items-center gap-2 rounded-full bg-foreground/[0.04] pl-1.5 pr-4"
                >
                  <BankLogo
                    name={suggested.name}
                    logoKey={suggested.logoKey}
                    size="sm"
                  />
                  <Typography variant="title2" weight="600">
                    {shortBankName(suggested.name)}
                  </Typography>
                </HapticPressable>
              ))
            : null}
          <HapticPressable
            accessibilityRole="button"
            feedback="selection"
            onPress={openSearch}
            className="h-11 flex-row items-center gap-1.5 rounded-full bg-foreground/[0.04] pl-4 pr-3"
          >
            <Typography variant="title2" weight="600">
              {isComplete && suggestions.length ? "Other bank" : "Choose bank"}
            </Typography>
            <Ionicons
              name="chevron-forward"
              size={16}
              color={palette.fg(0.4)}
            />
          </HapticPressable>
        </View>
      )}

      <View className="mt-6 min-h-[48px]">
        {check.state === "checking" && bank ? (
          <View className="flex-row items-center gap-2">
            <ActivityIndicator size="small" color={palette.fg(0.35)} />
            <Typography variant="title2" className="text-foreground/55">
              {`Checking with ${shortBankName(bank.name)}…`}
            </Typography>
          </View>
        ) : found ? (
          <View className="flex-row items-center gap-3 rounded-2xl bg-foreground/[0.04] px-4 py-3">
            <Ionicons
              name="checkmark-circle"
              size={20}
              color={palette.success}
            />
            <View className="flex-1">
              <Typography
                variant="title2"
                weight="700"
                numberOfLines={1}
                className="text-ink"
              >
                {found.accountName}
              </Typography>
              <Typography variant="body" className="text-foreground/55">
                Name confirmed by the bank
              </Typography>
            </View>
          </View>
        ) : check.state === "failed" ? (
          <Typography variant="title2" className="text-destructive">
            {check.message}
          </Typography>
        ) : null}
      </View>

      <BankSearchSheet
        ref={searchRef}
        banks={banksQuery.data ?? []}
        loading={banksQuery.isLoading}
        failed={banksQuery.isError}
        onRetry={() => void banksQuery.refetch()}
        onPick={(picked) => {
          searchRef.current?.dismiss();
          chooseBank(picked);
        }}
      />
    </FeatureScreen>
  );
}
