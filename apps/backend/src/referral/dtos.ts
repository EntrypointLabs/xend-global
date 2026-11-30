import { z } from 'zod';

/** Codes are shown in capitals; what a Consumer types is folded to match. */
export const ClaimReferralSchema = z.object({
  code: z
    .string()
    .trim()
    .min(4)
    .max(16)
    .transform((code) => code.toUpperCase()),
});
export type ClaimReferral = z.infer<typeof ClaimReferralSchema>;

export const LeaderboardQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type LeaderboardQuery = z.infer<typeof LeaderboardQuerySchema>;

export interface MyReferrals {
  code: string;
  /** What the Consumer shares: opens the app or the store with the code. */
  link: string;
  /** People who joined with this code and still have an Account. */
  referrals: number;
  /** Whether someone else's code is already on this Account. */
  referred: boolean;
  /** Whether this Account may still add someone else's code. */
  canClaim: boolean;
}

export interface ClaimReferralResponse {
  referred: true;
}

export interface LeaderboardEntry {
  rank: number;
  /** Their Prydd Name, or null for anyone who has not chosen one. */
  name: string | null;
  referrals: number;
}

export interface Leaderboard {
  entries: LeaderboardEntry[];
  generatedAt: string;
}
