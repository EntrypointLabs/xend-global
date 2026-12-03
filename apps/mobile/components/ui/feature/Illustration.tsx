import React from "react";
import { View, type ImageSourcePropType } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";

import { usePalette } from "@/hooks/usePalette";

/**
 * Every illustration a feature page can lead with. A name maps to its render
 * once the art exists; a new name can map to null and the slot holds a quiet
 * placeholder of the same size, so a page can be laid out before its art lands.
 * How the renders are made is in assets/illustrations/source.
 */
const ART: Record<IllustrationName, ImageSourcePropType | null> = {
  jar: require("@/assets/illustrations/jar.webp"),
  group: require("@/assets/illustrations/group.webp"),
  calendar: require("@/assets/illustrations/calendar.webp"),
  split: require("@/assets/illustrations/split.webp"),
  convert: require("@/assets/illustrations/convert.webp"),
  atm: require("@/assets/illustrations/atm.webp"),
  error: require("@/assets/illustrations/error.webp"),
  // Stands in until its own render is made: the convert coin already reads
  // as money changing form.
  deposit: require("@/assets/illustrations/convert.webp"),
  verify: require("@/assets/illustrations/verify.webp"),
  limit: require("@/assets/illustrations/limit.webp"),
  invite: require("@/assets/illustrations/invite.webp"),
  name: require("@/assets/illustrations/name.webp"),
  grow: require("@/assets/illustrations/grow.webp"),
  lend: require("@/assets/illustrations/lend.webp"),
  risk: require("@/assets/illustrations/risk.webp"),
};

export type IllustrationName =
  | "jar"
  | "group"
  | "calendar"
  | "split"
  | "convert"
  | "atm"
  | "error"
  | "deposit"
  | "verify"
  | "limit"
  | "invite"
  | "name"
  | "grow"
  | "lend"
  | "risk";

export function Illustration({
  name,
  size,
}: {
  name: IllustrationName;
  size: number;
}) {
  const palette = usePalette();
  const source = ART[name];
  if (source) {
    return (
      <Image
        source={source}
        style={{ width: size, height: size }}
        contentFit="contain"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    );
  }
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="items-center justify-center rounded-[36px] border border-dashed border-foreground/15 bg-foreground/[0.03]"
      style={{ width: size, height: size }}
    >
      <Ionicons
        name="image-outline"
        size={size * 0.18}
        color={palette.fg(0.18)}
      />
    </View>
  );
}
