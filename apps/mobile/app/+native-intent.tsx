import { referralCodeFromUrl, savePendingReferral } from "@/utils/referrals";
import { queueSendLink, sendNameFromUrl } from "@/utils/sendLinks";

/**
 * Every link the system opens the app with passes through here before routing.
 * An invite link is caught now because a signed-out Consumer is sent to login
 * before any screen for it could mount: the code is kept on the device and
 * offered once they have an Account. A send link goes to Home, which opens
 * Send on the amount step for that name.
 */
export async function redirectSystemPath({
  path,
}: {
  path: string;
  initial: boolean;
}): Promise<string> {
  try {
    const sendName = sendNameFromUrl(path);
    if (sendName) {
      queueSendLink(sendName);
      return "/";
    }
    const code = referralCodeFromUrl(path);
    if (!code) return path;
    await savePendingReferral(code);
    return "/invite/code";
  } catch {
    return path;
  }
}
