import React from "react";
import { View } from "react-native";

import { Typography } from "@/components/ui/atoms/Typography";
import { cn } from "@/utils/cn";

export interface ReviewRow {
  label: string;
  value: string;
  /** A quieter second line under the value, such as its naira worth. */
  note?: string;
}

/** The terms of a naira swap, in the card every naira surface uses. */
export function ReviewRows({ rows }: { rows: ReviewRow[] }) {
  return (
    <View className="rounded-[28px] border border-foreground/5 bg-card px-6 py-2">
      {rows.map((row, index) => (
        <View
          key={row.label}
          accessible
          accessibilityLabel={`${row.label}, ${row.value}${row.note ? `, ${row.note}` : ""}`}
          className={cn(
            "flex-row items-start justify-between gap-4 py-4",
            index > 0 && "border-t border-foreground/5"
          )}
        >
          <Typography weight="500" className="text-[15px] text-foreground/55">
            {row.label}
          </Typography>
          <View className="shrink items-end">
            <Typography
              weight="600"
              className="text-right text-[15px] tabular-nums text-ink"
            >
              {row.value}
            </Typography>
            {row.note ? (
              <Typography
                weight="500"
                className="mt-0.5 text-right text-[13px] tabular-nums text-foreground/45"
              >
                {row.note}
              </Typography>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}
