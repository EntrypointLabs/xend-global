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

/** The message the share sheet sends with a Consumer's code. */
export function referralShareMessage({ code, link }: MyReferrals): string {
  return `Join me on Prydd, the fastest way to send money. Use my code ${code} when you sign up: ${link}`;
}
