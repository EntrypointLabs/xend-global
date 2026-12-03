import { z } from 'zod';
import type { BankAccount } from './banking-provider.interface';

export const CreateNairaAccountBody = z
  .object({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    email: z.string().trim().email().max(254),
    bvn: z
      .string()
      .regex(/^\d{11}$/)
      .optional(),
    dateOfBirth: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    phoneNumber: z.string().trim().min(7).max(20).optional(),
  })
  .strict();
export const ReconcileNairaAccountBody = z
  .object({ accountId: z.string().uuid() })
  .strict();
export type ReconcileNairaAccountInput = z.infer<
  typeof ReconcileNairaAccountBody
>;
export type CreateNairaAccountInput = z.infer<typeof CreateNairaAccountBody>;
/** What the app is shown. The provider's own ids stay on the server. */
export type PublicBankAccount = Omit<
  BankAccount,
  'providerAccountId' | 'providerCustomerId'
>;
export interface NairaAccountRecord {
  id: string;
  provider: string;
  environment: 'sandbox';
  currency: 'NGN';
  status: 'creating' | 'active' | 'needs_attention';
  account: PublicBankAccount | null;
  createdAt: string;
  updatedAt: string;
}
