import { z } from "zod";

/**
 * Prydd Names: `/names/*` on the backend. Mirrors `apps/backend/src/names/`,
 * kept in sync by hand like the other API shapes.
 */
export const PryddNameSchema = z.object({
  name: z.string(),
  /** Null while names are Prydd usernames and not minted on-chain. */
  snsName: z.string().nullable(),
  url: z.string(),
  address: z.string(),
});
export type PryddName = z.infer<typeof PryddNameSchema>;

export const MyNameSchema = z.object({
  name: PryddNameSchema.nullable(),
  /** False until the server holds the key that signs claims. */
  claimsOpen: z.boolean().default(false),
});
export type MyName = z.infer<typeof MyNameSchema>;

export const NameAvailabilitySchema = z.union([
  z.object({ name: z.string(), available: z.literal(true) }),
  z.object({
    name: z.string(),
    available: z.literal(false),
    reason: z.enum([
      "too_short",
      "too_long",
      "invalid_characters",
      "reserved",
      "blocked",
      "taken",
    ]),
  }),
]);
export type NameAvailability = z.infer<typeof NameAvailabilitySchema>;

export const NAME_MIN_LENGTH = 3;
export const NAME_MAX_LENGTH = 20;

/** What the field keeps of what was typed: the characters a name may hold. */
export function sanitizeNameInput(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, NAME_MAX_LENGTH);
}

export const AVAILABILITY_MESSAGES: Record<
  Exclude<NameAvailability, { available: true }>["reason"],
  string
> = {
  too_short: `At least ${NAME_MIN_LENGTH} characters.`,
  too_long: `At most ${NAME_MAX_LENGTH} characters.`,
  invalid_characters: "Letters, numbers and single hyphens, not at either end.",
  reserved: "That name is reserved.",
  blocked: "That name isn't allowed.",
  taken: "That name is taken.",
};

export const MY_NAME_KEY = ["names", "me"] as const;
