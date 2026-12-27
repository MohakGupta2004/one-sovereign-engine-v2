import { z } from 'zod';

import {
  type CustomRequestInput,
  DOCUMENT_TYPES,
  REQUESTABLE_TYPES,
  type RequestItem,
} from './document-types';

const MAX_CUSTOM_REQUESTS = 20;

// The mime type and size limits are checked in the service, which has its own error codes.
export const createDocumentSchema = z
  .object({
    type: z.enum(DOCUMENT_TYPES),
    filename: z.string().trim().min(1).max(255),
    mimeType: z.string().min(1).max(100),
    sizeBytes: z.number().int().min(1),
    customRequestId: z.uuid().optional(),
  })
  .refine(
    (body) => body.customRequestId === undefined || body.type === 'OTHER',
    'customRequestId is only for type OTHER.',
  );

export const moveDocumentSchema = z.object({
  type: z.enum(DOCUMENT_TYPES),
});

function hasNoDuplicates(requests: RequestItem[]) {
  const types = new Set<string>();
  for (const request of requests) types.add(request.type);
  return types.size === requests.length;
}

function hasNoRepeatedFields(fields: CustomRequestInput[]) {
  const labels = new Set<string>();
  const ids = new Set<string>();
  for (const field of fields) {
    const label = field.label.toLowerCase();
    if (labels.has(label)) return false;
    labels.add(label);

    if (field.id === undefined) continue;
    if (ids.has(field.id)) return false;
    ids.add(field.id);
  }
  return true;
}

const customRequestSchema = z.object({
  id: z.uuid().optional(),
  label: z.string().trim().min(1).max(80),
  required: z.boolean(),
});

export const documentRequestsSchema = z.object({
  requests: z
    .array(z.object({ type: z.enum(REQUESTABLE_TYPES), required: z.boolean() }))
    .min(1)
    .refine(hasNoDuplicates, 'Each type can only be listed once.'),
  // Left out = the custom fields stay as they are.
  customRequests: z
    .array(customRequestSchema)
    .max(MAX_CUSTOM_REQUESTS)
    .refine(hasNoRepeatedFields, 'Each field needs its own label and id.')
    .optional(),
});

export const runPipelineSchema = z
  .object({
    mode: z.enum(['pending', 'all', 'one']),
    type: z.enum(DOCUMENT_TYPES).optional(),
  })
  .refine((body) => body.mode !== 'one' || body.type !== undefined, 'type is required for one.');

export type CreateDocumentData = z.infer<typeof createDocumentSchema>;
export type RunPipelineData = z.infer<typeof runPipelineSchema>;
