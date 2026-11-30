import { Connection, PublicKey } from "@solana/web3.js";
import * as Crypto from "expo-crypto";

/**
 * AllDomains (ANS) names such as `tolu.solana`, read straight from the chain.
 *
 * Written against the account layouts of `@onsol/tldparser` rather than
 * depending on it: that package pulls in ethers for its EVM half, which the
 * phone never needs. Program ids and seeds are AllDomains' own.
 */

const ANS_PROGRAM_ID = new PublicKey(
  "ALTNSZ46uaAUU7XUV6awvdorLGqAsPwa9shm7h4uP2FK"
);
const TLD_HOUSE_PROGRAM_ID = new PublicKey(
  "TLDHkysf5pCnKsVA4gXpNvmy7psXLPEu4LAdDJthT9S"
);
const NAME_HOUSE_PROGRAM_ID = new PublicKey(
  "NH3uX6FtVE2fNREAioP7hm5RaozotZxeL6khU1EHx51"
);
const HASH_PREFIX = "ALT Name Service";
const ORIGIN_TLD = "ANS";

// Name record: 8-byte discriminator, parent (32), owner (32), class (32),
// expires_at (u64 LE seconds, 0 = never).
const OWNER_OFFSET = 40;
const EXPIRES_OFFSET = 104;
const NAME_RECORD_MIN_LENGTH = 112;
// AllDomains' own resolver stops answering for a name with 45 days or less
// left, so a payment never goes to a name about to change hands.
const EXPIRY_MARGIN_MS = 45 * 24 * 60 * 60 * 1000;

// NFT record: discriminator (8), tag (1), bump (1), name (32), owner (32), mint (32).
const NFT_TAG_OFFSET = 8;
const NFT_ACTIVE_TAG = 1;
const NFT_MINT_OFFSET = 74;

const utf8 = (text: string) => new TextEncoder().encode(text);

async function hashedName(name: string): Promise<Uint8Array> {
  const hex = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    HASH_PREFIX + name,
    { encoding: Crypto.CryptoEncoding.HEX }
  );
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function nameAccountKey(hashed: Uint8Array, parent?: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      hashed,
      new Uint8Array(32),
      parent ? parent.toBytes() : new Uint8Array(32),
    ],
    ANS_PROGRAM_ID
  )[0];
}

/** Whether `name` is an AllDomains name the app resolves. */
export function isAllDomainsName(name: string): boolean {
  return /^[^.\s]+\.solana$/i.test(name.trim());
}

/**
 * The address `label.tld` sends to, or null when no such name is live.
 * A name held as an NFT resolves to whoever holds the NFT, as AllDomains does.
 */
export async function resolveAllDomainsName(
  connection: Connection,
  name: string
): Promise<string | null> {
  const [label, tldLabel] = name.trim().toLowerCase().split(".");
  const tld = `.${tldLabel}`;

  const origin = nameAccountKey(await hashedName(ORIGIN_TLD));
  const parent = nameAccountKey(await hashedName(tld), origin);
  const account = nameAccountKey(await hashedName(label), parent);

  const info = await connection.getAccountInfo(account);
  if (!info || info.data.length < NAME_RECORD_MIN_LENGTH) return null;
  const data = Uint8Array.from(info.data);

  const expiresAt = Number(
    new DataView(data.buffer).getBigUint64(EXPIRES_OFFSET, true)
  );
  if (expiresAt !== 0 && expiresAt * 1000 <= Date.now() + EXPIRY_MARGIN_MS) {
    return null;
  }
  const owner = new PublicKey(data.slice(OWNER_OFFSET, OWNER_OFFSET + 32));

  const [tldHouse] = PublicKey.findProgramAddressSync(
    [utf8("tld_house"), utf8(tld)],
    TLD_HOUSE_PROGRAM_ID
  );
  const [nameHouse] = PublicKey.findProgramAddressSync(
    [utf8("name_house"), tldHouse.toBytes()],
    NAME_HOUSE_PROGRAM_ID
  );
  const [nftRecord] = PublicKey.findProgramAddressSync(
    [utf8("nft_record"), nameHouse.toBytes(), account.toBytes()],
    NAME_HOUSE_PROGRAM_ID
  );
  if (!owner.equals(nftRecord)) return owner.toBase58();

  const record = await connection.getAccountInfo(nftRecord);
  if (!record) return null;
  const recordData = Uint8Array.from(record.data);
  if (recordData[NFT_TAG_OFFSET] !== NFT_ACTIVE_TAG) return null;
  const mint = new PublicKey(
    recordData.slice(NFT_MINT_OFFSET, NFT_MINT_OFFSET + 32)
  );
  const largest = await connection.getTokenLargestAccounts(mint);
  const holding = largest.value[0];
  if (!holding) return null;
  const parsed = await connection.getParsedAccountInfo(holding.address);
  const holder = (
    parsed.value?.data as { parsed?: { info?: { owner?: string } } } | undefined
  )?.parsed?.info?.owner;
  return holder ?? null;
}
