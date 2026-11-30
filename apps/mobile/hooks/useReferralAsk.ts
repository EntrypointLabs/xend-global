import { useEffect } from "react";
import { useRouter } from "expo-router";

import { useAuth } from "@/contexts/AuthContext";
import { apiClient } from "@/utils/apiClient";
import {
  clearPendingReferral,
  isInviteCodeOpen,
  markReferralAskShown,
  pendingReferral,
  referralAskShown,
} from "@/utils/referrals";

/** Long enough for Home to settle and for a link-opened page to mount first. */
const SETTLE_MS = 1200;

/**
 * Asks a new Consumer once whether a friend invited them, and offers a code
 * that arrived by link before they had an Account. Only while the server still
 * accepts a code, so established Accounts never see it.
 */
export function useReferralAsk(): void {
  const router = useRouter();
  const { isAuthenticated, needsContactEmail } = useAuth();

  useEffect(() => {
    if (!isAuthenticated || needsContactEmail) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        if (isInviteCodeOpen()) return;
        const pending = await pendingReferral();
        if (!pending && (await referralAskShown())) return;
        const mine = await apiClient.getMyReferrals();
        if (cancelled || isInviteCodeOpen()) return;
        if (!mine.canClaim) {
          await markReferralAskShown();
          await clearPendingReferral();
          return;
        }
        router.push("/invite/code");
      } catch {
        // Offered again on the next launch.
      }
    }, SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isAuthenticated, needsContactEmail, router]);
}
