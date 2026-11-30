import { createHash } from "crypto";
import { Connection, PublicKey } from "@solana/web3.js";

import { isAllDomainsName, resolveAllDomainsName } from "@/utils/allDomains";
import { isRecipientName, pryddNameLabel, snsLabel } from "@/utils/solana";

jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { HEX: "hex" },
  digestStringAsync: async (_algorithm: string, text: string) =>
    createHash("sha256").update(text, "utf8").digest("hex"),
}));

describe("isRecipientName", () => {
  it.each([
    "tolu.sns",
    "tolu.prydd.sns",
    "bonfida.sol",
    "head.solana",
    " Tolu.SNS ",
    "tolu",
    "@Tolu",
    "tolu.prydd.co",
    "https://tolu.prydd.co/",
  ])("accepts %s", (name) => expect(isRecipientName(name)).toBe(true));

  it.each(["tolu.abc", "tolu.sns.xyz", "a b.sns", "", "to", "Tolu"])(
    "rejects %s",
    (name) => expect(isRecipientName(name)).toBe(false)
  );
});

describe("pryddNameLabel", () => {
  it.each([
    ["tolu", "tolu"],
    ["@Ada-O", "ada-o"],
    ["ADA-O.prydd.co", "ada-o"],
    ["https://kemi.prydd.co", "kemi"],
  ])("reads %s as %s", (input, label) =>
    expect(pryddNameLabel(input)).toBe(label)
  );

  it.each([
    "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    "7xKXtg",
    "-tolu",
    "tolu-",
    "tolu.prydd.com",
    "evil.com/tolu.prydd.co",
  ])("ignores %s", (input) => expect(pryddNameLabel(input)).toBeNull());
});

describe("snsLabel", () => {
  it("drops either ending, since .sns and .sol are the same registry", () => {
    expect(snsLabel("Tolu.Prydd.SNS")).toBe("tolu.prydd");
    expect(snsLabel("bonfida.sol")).toBe("bonfida");
  });
});

describe("resolveAllDomainsName", () => {
  const OWNER = new PublicKey("9Vb7gLmFKegFkEsvcYRkWnR7FFbgfi3fyMvLHeGEbbDG");
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  function record(expiresAt: number, owner = OWNER): Buffer {
    const data = Buffer.alloc(200);
    data.set(owner.toBytes(), 40);
    data.writeBigUInt64LE(BigInt(expiresAt), 104);
    return data;
  }

  function connectionWith(data: Buffer | null): Connection {
    return {
      getAccountInfo: jest.fn().mockResolvedValue(data ? { data } : null),
    } as unknown as Connection;
  }

  it("matches only .solana names", () => {
    expect(isAllDomainsName("head.solana")).toBe(true);
    expect(isAllDomainsName("head.sol")).toBe(false);
    expect(isAllDomainsName("a.b.solana")).toBe(false);
  });

  it("returns the owner of a name that never expires", async () => {
    await expect(
      resolveAllDomainsName(connectionWith(record(0)), "head.solana")
    ).resolves.toBe(OWNER.toBase58());
  });

  it("returns null for a name that does not exist", async () => {
    await expect(
      resolveAllDomainsName(connectionWith(null), "nobody.solana")
    ).resolves.toBeNull();
  });

  it("stops resolving a name with 45 days or less left", async () => {
    const thirtyDays = nowSeconds() + 30 * 24 * 60 * 60;
    await expect(
      resolveAllDomainsName(connectionWith(record(thirtyDays)), "head.solana")
    ).resolves.toBeNull();
    const ninetyDays = nowSeconds() + 90 * 24 * 60 * 60;
    await expect(
      resolveAllDomainsName(connectionWith(record(ninetyDays)), "head.solana")
    ).resolves.toBe(OWNER.toBase58());
  });
});
