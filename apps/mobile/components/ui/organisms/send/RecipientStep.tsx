import React, { useRef, useEffect, useMemo, useCallback, memo } from "react";
import {
  View,
  TouchableOpacity,
  TouchableWithoutFeedback,
  Keyboard,
} from "react-native";
import { Typography } from "@/components/ui/atoms/Typography";
import * as Clipboard from "expo-clipboard";
import {
  Ionicons,
  FontAwesome5,
  MaterialCommunityIcons,
} from "@expo/vector-icons";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import TabHeaderText from "@/components/ui/atoms/TabHeaderText";
import {
  BottomSheetTextInput,
  BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import { truncateAddress } from "@/utils/helper";
import { TextInput } from "react-native-gesture-handler";
import { NameLookupError, isPublicKey, isRecipientName } from "@/utils/solana";
import { resolveSendName } from "@/utils/pryddNames";
import { cn } from "@/utils/cn";
import { useQuery } from "@tanstack/react-query";
import { useDebounce } from "@/hooks/useDebounce";
import { useContacts } from "@/hooks/useContacts";
import { useRecentRecipients } from "@/hooks/useRecentRecipients";
import { usePalette } from "@/hooks/usePalette";
import { RecipientRow } from "./RecipientParts";
import { withSystemPrompt } from "@/utils/systemPrompt";

interface RecipientStepProps {
  onClose: () => void;
  onNext: (recipient: string) => void;
  onScanPress: () => void;
  recipient: string;
  setRecipient: (recipient: string) => void;
  /** Off when Send opens on the amount step, where a keyboard would cover the pad. */
  autoFocus?: boolean;
}

export default memo(function RecipientStep({
  onNext,
  onScanPress,
  recipient,
  setRecipient,
  autoFocus = true,
}: RecipientStepProps) {
  const palette = usePalette();
  const inputRef = useRef<TextInput | null>(null);
  const debouncedRecipient = useDebounce(recipient, 400);
  const { contacts } = useContacts();
  // Saved addresses are listed above under their own name, so repeating them
  // here would put the same wallet on screen twice with two different labels.
  const savedAddresses = useMemo(
    () => contacts.map((c) => c.address),
    [contacts]
  );
  const { recipients } = useRecentRecipients({ exclude: savedAddresses });
  const sendsTo = useMemo(
    () => new Map(recipients.map((r) => [r.address, r.sends])),
    [recipients]
  );

  const isSns = isRecipientName(debouncedRecipient);

  const {
    data: resolvedAddress,
    isLoading: isResolving,
    error: resolveError,
  } = useQuery({
    queryKey: ["resolve-solana-name", debouncedRecipient],
    queryFn: () => resolveSendName(debouncedRecipient),
    enabled: Boolean(
      debouncedRecipient && !isPublicKey(debouncedRecipient) && isSns
    ),
    retry: (count, error) =>
      count < 2 &&
      !(error instanceof NameLookupError && error.failure === "not-found"),
    retryDelay: (attempt) => 1_500 * (attempt + 1),
  });

  const handlePaste = async () => {
    const text = await withSystemPrompt(() => Clipboard.getStringAsync());
    if (!text) return;
    if (isPublicKey(text)) {
      setRecipient(text);
    }
    if (isRecipientName(text)) {
      setRecipient(text.trim());
    }
  };

  const handleContinue = useCallback(() => {
    if (isPublicKey(debouncedRecipient)) {
      onNext(debouncedRecipient);
    } else if (resolvedAddress) {
      onNext(resolvedAddress);
    }
  }, [debouncedRecipient, resolvedAddress, onNext]);

  // Focus input on mount
  useEffect(() => {
    if (!autoFocus) return;
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 300);
    return () => clearTimeout(timer);
  }, [autoFocus]);

  const { isValid, label, icon } = useMemo(() => {
    if (debouncedRecipient.length === 0) {
      return {
        isValid: true,
        label:
          "Enter a Prydd name, a Solana address, or a .sns or .solana name",
      };
    }

    const target = isPublicKey(debouncedRecipient)
      ? debouncedRecipient
      : resolvedAddress;
    const sends = (target && sendsTo.get(target)) ?? 0;
    const sendsLabel =
      sends === 0 ? "New address" : `${sends} send${sends === 1 ? "" : "s"}`;

    if (isSns) {
      if (isResolving) {
        return {
          isValid: true,
          label: "Resolving...",
          icon: (
            <FontAwesome5
              name="spinner"
              size={14}
              color={palette.dark ? palette.info : "blue"}
              className="animate-spin"
            />
          ),
        };
      }
      if (resolveError) {
        const errLabel = resolveError.message;
        return {
          isValid: false,
          label: errLabel,
          icon: (
            <MaterialCommunityIcons
              name="alert-decagram"
              size={14}
              color={palette.dark ? palette.destructive : "red"}
            />
          ),
        };
      }
      if (resolvedAddress) {
        return {
          isValid: true,
          label: `${truncateAddress(resolvedAddress)} • ${sendsLabel}`,
          icon: (
            <MaterialCommunityIcons
              name="check-decagram"
              size={14}
              color={palette.dark ? palette.success : "green"}
            />
          ),
        };
      }
      return {
        isValid: true,
        label:
          "Enter a Prydd name, a Solana address, or a .sns or .solana name",
      };
    }

    if (isPublicKey(debouncedRecipient)) {
      return {
        isValid: true,
        label: sendsLabel,
        icon: (
          <MaterialCommunityIcons
            name="clock-time-nine"
            size={14}
            color={palette.dark ? palette.fg(0.3) : "lightgrey"}
          />
        ),
      };
    }

    return { isValid: false, label: "Invalid Solana address" };
  }, [
    debouncedRecipient,
    isResolving,
    resolveError,
    resolvedAddress,
    isSns,
    sendsTo,
    palette,
  ]);

  const isContinueDisabled = useMemo(() => {
    if (debouncedRecipient.length === 0 || !isValid) return true;
    return !isPublicKey(debouncedRecipient) && !resolvedAddress;
  }, [isValid, debouncedRecipient, resolvedAddress]);

  return (
    <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
      <View className="flex-1">
        <View className="mb-8 flex-row items-center justify-between px-4">
          <View className="h-10 w-10" />
          <TabHeaderText className="pb-0 text-center font-semibold">
            Choose recipient
          </TabHeaderText>
          <TouchableOpacity
            onPress={onScanPress}
            className="h-10 w-10 items-center justify-center"
          >
            <Ionicons
              name="scan-outline"
              size={24}
              color={palette.foreground}
            />
          </TouchableOpacity>
        </View>

        <View className="mx-4 mb-8 rounded-[24px] border border-white bg-[#F9F9F9] p-4 dark:border-foreground/10 dark:bg-muted">
          <TouchableOpacity
            className="relative bg-transparent"
            onPress={() => inputRef.current?.focus()}
          >
            <BottomSheetTextInput
              className="-ml-1 mb-1.5 w-[235px] py-0 text-base font-medium text-foreground/90"
              placeholder="Address or name"
              placeholderTextColor={palette.fg(0.3)}
              keyboardAppearance={palette.dark ? "dark" : "light"}
              value={recipient}
              onChangeText={setRecipient}
              autoCapitalize="none"
              autoCorrect={false}
              ref={inputRef}
              style={{ fontFamily: "Inter_500Medium" }}
              returnKeyType="go"
              onSubmitEditing={handleContinue}
              submitBehavior="blurAndSubmit"
              multiline
            />
            <TouchableOpacity
              onPress={() => inputRef.current?.focus()}
              className="mb-2.5 flex-row items-center justify-start gap-1"
            >
              {icon}
              <Typography
                weight="600"
                className={cn(
                  "text-xs text-foreground/30",
                  !isValid && "text-red-500"
                )}
              >
                {label}
              </Typography>
            </TouchableOpacity>

            {recipient && (
              <HapticPressable
                className="absolute -right-5 -top-5 z-10 p-5 transition-all duration-200 ease-in-out"
                onPress={() => setRecipient("")}
              >
                <Ionicons
                  name="close-circle"
                  size={20}
                  color={palette.dark ? palette.fg(0.3) : "lightgrey"}
                />
              </HapticPressable>
            )}
          </TouchableOpacity>

          <View className="flex-row gap-2.5">
            <HapticPressable
              className={cn(
                "rounded-full px-6 py-[8px]",
                !isContinueDisabled ? "bg-primary" : "bg-primary/30"
              )}
              onPress={handleContinue}
              disabled={isContinueDisabled}
            >
              <Typography weight="600" className="text-primary-foreground">
                Continue
              </Typography>
            </HapticPressable>

            <HapticPressable
              className="flex-row items-center gap-1 rounded-full bg-foreground/10 px-6 py-[8px]"
              onPress={handlePaste}
            >
              <Ionicons name="document" size={16} color={palette.foreground} />
              <Typography weight="600" className="text-foreground">
                Paste
              </Typography>
            </HapticPressable>
          </View>
        </View>

        {/* A section with nothing in it is dropped rather than shown empty: a
            Consumer who has never sent has no use for a heading saying so. */}
        <BottomSheetScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {contacts.length > 0 && (
            <>
              <Typography
                weight="600"
                className="mb-4 ml-5 text-lg text-foreground"
              >
                Address book
              </Typography>
              {contacts.map((contact) => (
                <RecipientRow
                  key={contact.address}
                  title={contact.name}
                  subtitle={truncateAddress(contact.address)}
                  onPress={() => {
                    setRecipient(contact.address);
                    onNext(contact.address);
                  }}
                />
              ))}
            </>
          )}

          {recipients.length > 0 && (
            <>
              <Typography
                weight="600"
                className={cn(
                  "mb-4 ml-5 text-lg text-foreground",
                  contacts.length > 0 && "mt-4"
                )}
              >
                Recent addresses
              </Typography>
              {recipients.map((entry) => (
                <RecipientRow
                  key={entry.address}
                  title={truncateAddress(entry.address)}
                  subtitle={`${entry.sends} send${entry.sends === 1 ? "" : "s"}`}
                  onPress={() => {
                    setRecipient(entry.address);
                    onNext(entry.address);
                  }}
                />
              ))}
            </>
          )}
        </BottomSheetScrollView>
      </View>
    </TouchableWithoutFeedback>
  );
});
