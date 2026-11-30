import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";

/**
 * GET /referrals/me and POST /referrals/claim. Mirrors `apps/backend/src/
 * referral/dtos.ts`, kept in sync by hand like the other API shapes.
 */
export const MyReferralsSchema = z.object({
  code: z.string(),
  link: z.string(),
  referrals: z.number().int().nonnegative(),
  referred: z.boolean(),
  canClaim: z.boolean(),
});
export type MyReferrals = z.infer<typeof MyReferralsSchema>;

export const ClaimReferralResponseSchema = z.object({
  referred: z.literal(true),
});

export const LEADERBOARD_URL = "https://prydd.co/leaderboard";

/** The message the share sheet sends with a Consumer's link. */
export function referralShareMessage({ code, link }: MyReferrals): string {
  return `Join me on Prydd, the fastest way to send money. My code is ${code}: ${link}`;
}

/** The link without its scheme, as it reads on screen. */
export function displayLink(link: string): string {
  return link.replace(/^https?:\/\//, "");
}

const CODE = /^[A-Za-z0-9]{4,16}$/;

/**
 * The code in an invite link, or null for any other link. Accepts
 * `https://prydd.co/r/CODE`, the bare path `/r/CODE` the router hands over,
 * and an app-scheme link such as `xend://r/CODE`, where `r` reads as the host.
 */
export function referralCodeFromUrl(url: string): string | null {
  const path = url
    .replace(/^(?!https?:)[a-z][a-z0-9+.-]*:\/\//i, "/")
    .replace(/^https?:\/\/(www\.)?prydd\.co(?=\/|$)/i, "")
    .split(/[?#]/)[0];
  const match = /^\/r\/([^/]+)\/?$/.exec(path);
  if (!match || !CODE.test(match[1])) return null;
  return match[1].toUpperCase();
}

const PENDING_KEY = "referral.pending-code";
const ASKED_KEY = "referral.asked";

/**
 * An invite link can arrive before there is an Account to add it to, so the
 * code waits on the device until the Consumer is signed in.
 */
export async function savePendingReferral(code: string): Promise<void> {
  await AsyncStorage.setItem(PENDING_KEY, code);
}

export async function pendingReferral(): Promise<string | null> {
  return AsyncStorage.getItem(PENDING_KEY);
}

export async function clearPendingReferral(): Promise<void> {
  await AsyncStorage.removeItem(PENDING_KEY);
}

/** The "Did a friend invite you?" page shows once per install. */
export async function referralAskShown(): Promise<boolean> {
  return (await AsyncStorage.getItem(ASKED_KEY)) === "1";
}

export async function markReferralAskShown(): Promise<void> {
  await AsyncStorage.setItem(ASKED_KEY, "1");
}

let inviteCodeOpen = false;

/** Lets Home's one-time ask stand aside when a link already opened the page. */
export function setInviteCodeOpen(open: boolean): void {
  inviteCodeOpen = open;
}

export function isInviteCodeOpen(): boolean {
  return inviteCodeOpen;
}

export const MY_REFERRALS_KEY = ["referrals", "me"] as const;
