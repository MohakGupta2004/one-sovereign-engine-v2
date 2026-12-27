import { z } from 'zod';

export const MAX_SHOWN = 12;
const MAX_CAPTION_LENGTH = 200;

function hasNoDuplicates(ids: string[]) {
  return new Set(ids).size === ids.length;
}

export const pictureOrderSchema = z.object({
  pictureIds: z
    .array(z.uuid())
    .max(MAX_SHOWN)
    .refine(hasNoDuplicates, 'Each picture can only be listed once.'),
});

export const pictureCaptionSchema = z.object({
  caption: z.string().trim().max(MAX_CAPTION_LENGTH).nullable(),
});
