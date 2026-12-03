import { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Help the Consumer is pointed towards until they have opened it once on this
 * install. Neither opens by itself: an interruption nobody asked for is worse
 * than help that has to be found.
 */
export type GuideId = "earn" | "home-tour";

const key = (id: GuideId) => `guide.seen.${id}`;
const listeners = new Set<(id: GuideId) => void>();

export async function guideSeen(id: GuideId): Promise<boolean> {
  return (await AsyncStorage.getItem(key(id))) === "1";
}

export async function markGuideSeen(id: GuideId): Promise<void> {
  await AsyncStorage.setItem(key(id), "1");
  listeners.forEach((listener) => listener(id));
}

/**
 * Whether a guide has been opened on this install. Null until storage has
 * been read, so nothing points at a guide before it is known to be unseen.
 */
export function useGuideSeen(id: GuideId): boolean | null {
  const [seen, setSeen] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    void guideSeen(id)
      .then((value) => {
        if (!cancelled) setSeen(value);
      })
      .catch(() => undefined);
    const listener = (marked: GuideId) => {
      if (marked === id) setSeen(true);
    };
    listeners.add(listener);
    return () => {
      cancelled = true;
      listeners.delete(listener);
    };
  }, [id]);
  return seen;
}
