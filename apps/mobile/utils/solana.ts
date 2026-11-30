import { Connection, PublicKey } from "@solana/web3.js";
import { ErrorType, SNSError, resolve } from "@bonfida/spl-name-service";

import { isAllDomainsName, resolveAllDomainsName } from "@/utils/allDomains";
import { SOLANA_RPC_URL } from "@/utils/cluster";

const connection = new Connection(SOLANA_RPC_URL);

export function isPublicKey(address: string): boolean {
  try {
    new PublicKey(address);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether an address could ever sign, and so could ever be a recovery key.
 *
 * Stricter than {@link isPublicKey} on purpose. Any 32 bytes parse as a
 * PublicKey, including program-derived addresses, which sit off the Ed25519
 * curve and have no private key at all. One of those accepted as a recovery
 * key would look completely normal and be unable to sign the day it was needed.
 */
export function isSignerAddress(address: string): boolean {
  try {
    return PublicKey.isOnCurve(new PublicKey(address).toBytes());
  } catch {
    return false;
  }
}

export type NameLookupFailure = "not-found" | "unavailable";

/**
 * A name lookup that did not produce an address. `not-found` means the name
 * is unregistered; `unavailable` means the RPC could not answer (rate limit,
 * network), so the name may be perfectly fine and the Consumer should retry.
 */
export class NameLookupError extends Error {
  constructor(
    readonly failure: NameLookupFailure,
    message: string
  ) {
    super(message);
    this.name = "NameLookupError";
  }
}

const NOT_FOUND_TYPES: string[] = [
  ErrorType.AccountDoesNotExist,
  ErrorType.DomainDoesNotExist,
  ErrorType.NoAccountData,
  ErrorType.InvalidDomain,
  ErrorType.InvalidSubdomain,
  ErrorType.NftRecordNotFound,
  ErrorType.CouldNotFindNftOwner,
];

const PRYDD_LABEL = "([a-z0-9](?:[a-z0-9-]{1,18}[a-z0-9]))";

/**
 * The Prydd name in `@tolu`, `tolu.prydd.co` (with or without https://) or a
 * bare `tolu`, or null. A bare name must be lowercase: wallet addresses are
 * base58 with capitals, so a half-typed address is never taken for a name.
 */
export function pryddNameLabel(text: string): string | null {
  const t = text.trim();
  const match =
    new RegExp(`^@${PRYDD_LABEL}$`, "i").exec(t) ??
    new RegExp(`^(?:https?://)?${PRYDD_LABEL}\\.prydd\\.co/?$`, "i").exec(t) ??
    new RegExp(`^${PRYDD_LABEL}$`).exec(t);
  return match ? match[1].toLowerCase() : null;
}

/**
 * The names Send accepts: Prydd names, SNS names ending `.sns` or `.sol`, and
 * AllDomains names ending `.solana`. Anything else is treated as an address.
 */
export function isRecipientName(text: string): boolean {
  return (
    pryddNameLabel(text) !== null ||
    /^[^\s]+\.(sns|sol|solana)$/i.test(text.trim())
  );
}

/**
 * The SNS label without its ending. `.sns` is what SNS calls the registry
 * that was `.sol` until August 2026: the same accounts under both endings, and
 * this SDK version only strips `.sol` itself.
 */
export function snsLabel(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\.(sns|sol)$/, "");
}

/**
 * Resolves a name to the address that receives funds.
 *
 * SNS goes through the SDK's resolver rather than reading the registry owner:
 * a tokenized name's registry owner is the NFT program, not the holder, so the
 * owner read sent such names to the wrong place. Program-derived addresses are
 * allowed because a Squads vault is one.
 */
export async function resolveRecipientName(name: string): Promise<string> {
  if (isAllDomainsName(name)) {
    let address: string | null;
    try {
      address = await resolveAllDomainsName(connection, name);
    } catch {
      throw new NameLookupError(
        "unavailable",
        "Couldn't look up that name. Try again in a moment."
      );
    }
    if (!address) {
      throw new NameLookupError("not-found", "No matching address found");
    }
    return address;
  }
  try {
    const address = await resolve(connection, snsLabel(name), {
      allowPda: "any",
    });
    return address.toBase58();
  } catch (err) {
    if (err instanceof SNSError && NOT_FOUND_TYPES.includes(err.type)) {
      throw new NameLookupError("not-found", "No matching address found");
    }
    throw new NameLookupError(
      "unavailable",
      "Couldn't look up that name. Try again in a moment."
    );
  }
}

export function formatAmount(amount: string, decimal: number): string {
  return (Number(amount) / Math.pow(10, decimal)).toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}
