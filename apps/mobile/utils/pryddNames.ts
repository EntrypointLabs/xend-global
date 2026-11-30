import { apiClient, apiErrorStatus } from "@/utils/apiClient";
import {
  NameLookupError,
  pryddNameLabel,
  resolveRecipientName,
} from "@/utils/solana";

/**
 * Resolves anything Send accepts as a name. Prydd names are looked up on our
 * backend (they are usernames, not on-chain names); the rest go to SNS or
 * AllDomains.
 */
export async function resolveSendName(name: string): Promise<string> {
  const prydd = pryddNameLabel(name);
  if (!prydd) return resolveRecipientName(name);
  try {
    return (await apiClient.lookupPryddName(prydd)).address;
  } catch (err) {
    if (apiErrorStatus(err) === 404) {
      throw new NameLookupError(
        "not-found",
        `No one on Prydd is called ${prydd}`
      );
    }
    throw new NameLookupError(
      "unavailable",
      "Couldn't look up that name. Try again in a moment."
    );
  }
}
