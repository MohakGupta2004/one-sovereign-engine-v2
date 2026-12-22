import { z } from 'zod';

import { DOCUMENT_TYPES, REQUESTABLE_TYPES, type RequestItem } from './document-types';

// The mime type and size limits are checked in the service, which has its own error codes.
export const createDocumentSchema = z.object({
  type: z.enum(DOCUMENT_TYPES),
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().min(1).max(100),
  sizeBytes: z.number().int().min(1),
});

export const moveDocumentSchema = z.object({
  type: z.enum(DOCUMENT_TYPES),
});

function hasNoDuplicates(requests: RequestItem[]) {
  const types = new Set<string>();
  for (const request of requests) types.add(request.type);
  return types.size === requests.length;
}

export const documentRequestsSchema = z.object({
  requests: z
    .array(z.object({ type: z.enum(REQUESTABLE_TYPES), required: z.boolean() }))
    .min(1)
    .refine(hasNoDuplicates, 'Each type can only be listed once.'),
});

export const runPipelineSchema = z
  .object({
    mode: z.enum(['pending', 'all', 'one']),
    type: z.enum(DOCUMENT_TYPES).optional(),
  })
  .refine((body) => body.mode !== 'one' || body.type !== undefined, 'type is required for one.');

export type CreateDocumentData = z.infer<typeof createDocumentSchema>;
export type RunPipelineData = z.infer<typeof runPipelineSchema>;
