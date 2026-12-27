import { z } from 'zod';

const MAX_EMAIL_LENGTH = 254;

// Trimmed and lowercased first, so the same address typed two ways is one request.
export const createEmailChangeSchema = z.object({
  newEmail: z.string().trim().toLowerCase().max(MAX_EMAIL_LENGTH).pipe(z.email()),
});
