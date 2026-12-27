import { z } from 'zod';

import { MAX_SIGNATURE_BYTES } from './consent-signature';

// The PNG is checked in the service, which has its own error codes.
export const signConsentSchema = z.object({
  // The form the borrower read, so a signature can never land on text they were not shown.
  formVersion: z.string().min(1).max(40),
  formSha256: z.string().regex(/^[0-9a-f]{64}$/),
  // The ids of the statements they ticked.
  accepted: z.array(z.string().min(1).max(60)).max(20),
  signerName: z.string().trim().min(2).max(120),
  signatureMethod: z.enum(['DRAWN', 'TYPED']),
  // The signature PNG as base64, with or without a data: URL prefix.
  signature: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_SIGNATURE_BYTES * 4) / 3) + 100),
  // The code emailed to the borrower, which proves the signer can read that inbox.
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code from the email.'),
  // The browser's IANA time zone, such as America/Vancouver, to print the local signing time.
  timeZone: z.string().max(64).optional(),
});

export type SignConsentData = z.infer<typeof signConsentSchema>;
