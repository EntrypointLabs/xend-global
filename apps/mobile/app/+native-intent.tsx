import { referralCodeFromUrl, savePendingReferral } from "@/utils/referrals";

/**
 * Every link the system opens the app with passes through here before routing.
 * An invite link is caught now because a signed-out Consumer is sent to login
 * before any screen for it could mount: the code is kept on the device and
 * offered once they have an Account.
 */
export async function redirectSystemPath({
  path,
}: {
  path: string;
  initial: boolean;
}): Promise<string> {
  try {
    const code = referralCodeFromUrl(path);
    if (!code) return path;
    await savePendingReferral(code);
    return "/invite/code";
  } catch {
    return path;
  }
}
