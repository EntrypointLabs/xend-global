# 0043: Prydd Names are SNS subdomains owned by the vault

**Status:** Proposed
**Date:** 2026-11-29
**Deciders:** Product owner and implementation review
**Tags:** names, solana, backend, mobile, website

## Context and Problem Statement

Consumers want a public name to be paid at and to appear by on the referral leaderboard. The product owner chose one name per Account, opt-in, given as two things: `tolu.prydd.sns`, which any Solana wallet resolves to the Consumer's Account, and `tolu.prydd.co`, a public card for it. The glossary called an **SNS Name** "an input convenience, not a stored identity" and steered away from usernames, so this adds a new concept, the **Prydd Name**.

The name has to resolve everywhere without Prydd in the path, and Prydd has to be able to take it back from an impersonator or a closed Account.

## Decision Drivers

- Phantom, Solflare and Prydd's own Send already resolve SNS names by the name account's owner, with no record reading needed.
- Prydd must keep the power to take a name back without the Consumer's signature.
- Every on-chain byte is rent Prydd pays.
- The card on `tolu.prydd.co` must show exactly where a Send to `tolu.prydd.sns` lands.
- The address, and through it the Balance and payment history, becomes public. That is the Consumer's choice to make, knowingly.

## Considered Options

1. **The vault owns the subdomain.** Prydd, as `prydd.sns`'s owner, creates `tolu.prydd.sns` and transfers it to the vault in one transaction.
2. **Prydd owns the subdomain and sets a SOL record** pointing at the vault.
3. **Off-chain names only**, in Prydd's database, served at `tolu.prydd.co`.

## Decision Outcome

Chosen option: **"The vault owns the subdomain"**, because it resolves natively in every wallet and still leaves Prydd in control: the name program lets the parent domain's owner transfer a subdomain without the subdomain owner's signature.

- **Claim**: `createSubdomain` (with 0 bytes of data, so rent covers only the header and reverse record) and a transfer to the vault, in one transaction signed and paid for by the names authority.
- **Release**: transfer back with the parent owner's signature, then delete, in one transaction. A released name resolves to nothing, not to Prydd.
- **Source of truth**: the chain says where a name points. `prydd_names` records who asked for which name, so names can be refused twice, held back for 30 days after release, and released when an Account closes.
- **The card** on `<name>.prydd.co` reads the name from Solana itself, not from the backend. The website routes any subdomain of `prydd.co` except `www` to the card. DNS has one wildcard record, so an unknown name resolves at the DNS level and the website answers with a "nobody has this name yet" page.
- **Rules**: 3 to 20 characters, lowercase letters, digits and single hyphens. Reserved labels (`pay`, `www`, `api`, ...) and brand words are refused, and abuse words are refused when they form a whole hyphen-separated part, so real names like Shittu or Nazir still pass.
- **Privacy**: the claim screen says the address and the activity behind it become public, and asks for confirmation.

### Consequences

- ✅ **Good:** `tolu.prydd.sns` works in Prydd's Send with no new resolver, and in every wallet that has added `.sns`.
- ⚠️ **Bad:** SNS renamed this registry from `.sol` to `.sns` in August 2026 and wallets are adding `.sns` one by one, so for a while some wallets will not resolve a Prydd Name. New `.sol` names now live on a different program and cannot have subdomains, so they are not an option.
- ✅ **Good:** The card can never disagree with what a wallet resolves.
- ✅ **Good:** Prydd can take back any name with one signature.
- ⚠️ **Bad:** A server-held key (`PRYDD_NAMES_AUTHORITY_SECRET_KEY`) owns `prydd.sns` and pays for every claim. Losing it loses control of every name. It needs the same custody as the settlement authority.
- ⚠️ **Bad:** A Consumer's address is public once they choose a name, and so is everything on-chain behind it.
- ⚠️ **Bad:** The vault owns the name, so in principle the Account could transfer it elsewhere. Prydd's Account policies do not expose that, and Prydd can take it back.

## Pros and Cons of the Options

### The vault owns the subdomain

- ✅ Resolves everywhere by ownership alone.
- ✅ Revocable by the parent owner.
- ❌ The Account technically holds an asset it could move.

### Prydd owns the subdomain and sets a SOL record

- ✅ The Account holds nothing.
- ❌ A SOL record must be signed by the address it names to pass staleness and right-of-association checks, which a Squads vault cannot easily do; wallets that ignore unverified records would resolve the name to Prydd.

### Off-chain names only

- ✅ No key, no rent.
- ❌ No wallet outside Prydd can resolve the name, which is half of what was asked for.

## More Information

- `apps/backend/src/names/` (rules, service, chain adapter, store)
- `apps/backend/scripts/names-devnet.ts` (register the devnet parent; claim, resolve and release by hand)
- `prydd-website`: `proxy.ts`, `lib/names.ts`, `app/name/[name]/`
- `apps/mobile/app/(tabs)/settings/name.tsx`

## Amendment, 2026-11-30: minting paused

Most wallets do not resolve SNS names yet, so a `tolu.prydd.sns` subdomain would cost rent for every name with little use. The product owner chose to launch Prydd Names as names kept by Prydd: `tolu` (or `@tolu`, or `tolu.prydd.co`) resolves in Send through `GET /names/:name`, and `tolu.prydd.co` stays the public card. Nothing is written on-chain and no names authority is needed.

The on-chain path described above is kept, not removed, behind `PRYDD_NAMES_ONCHAIN` (default off). Turning it on later can mint names for Consumers who choose to, for example from a button on their name page. Names claimed while it is off have no subdomain; minting them is a later step this amendment does not design.
