import AsyncStorage from "@react-native-async-storage/async-storage";

/** Each guide opens by itself once per install; after that it is asked for. */
export type GuideId = "earn" | "home-tour";

const key = (id: GuideId) => `guide.seen.${id}`;

export async function guideSeen(id: GuideId): Promise<boolean> {
  return (await AsyncStorage.getItem(key(id))) === "1";
}

export async function markGuideSeen(id: GuideId): Promise<void> {
  await AsyncStorage.setItem(key(id), "1");
}
