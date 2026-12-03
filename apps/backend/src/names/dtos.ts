import { z } from 'zod';

export const ClaimNameSchema = z.object({ name: z.string().max(64) });
export type ClaimName = z.infer<typeof ClaimNameSchema>;

export const AvailabilityQuerySchema = z.object({ name: z.string().max(64) });
export type AvailabilityQuery = z.infer<typeof AvailabilityQuerySchema>;
