import { z } from 'zod';

import { AppError } from '../../errors/app-error';

const MAX_MESSAGES = 400;

export const saveConversationSchema = z.object({
  title: z.string().min(1).max(120),
  messages: z.array(z.any()).max(MAX_MESSAGES),
  lead: z.record(z.string(), z.any()).nullable(),
});

export const createBorrowerCaseSchema = z.object({
  conversationId: z.string().min(1).max(64),
  caseName: z.string().min(1).max(200),
  transactionType: z.enum(['PURCHASE', 'REFINANCE']).optional(),
  dealType: z.enum(['LAND', 'HOUSE']).optional(),
});

const text = z.string().max(1000).nullable().optional();
const amount = z.number().min(0).nullable().optional();
const yesNo = z.boolean().nullable().optional();
const list = z.array(z.any()).max(10).nullable().optional();

export const saveIntakeSchema = z.object({
  situation: text,
  referralSource: text,
  transactionType: z.enum(['purchase', 'refinance']).nullable().optional(),
  propertyCity: text,
  propertyProvince: text,
  propertyType: z
    .enum(['detached', 'semi_detached', 'townhouse', 'condo', 'multi_unit', 'land', 'other'])
    .nullable()
    .optional(),
  propertyValue: amount,
  valuationSource: text,
  downPayment: amount,
  hasPurchaseContract: yesNo,
  subjectRemovalDate: text,
  lookingDuration: text,
  mortgages: list,
  refinanceReason: text,
  paymentsUpToDate: yesNo,
  spokeToBankOrBroker: yesNo,
  bankFeedback: text,
  canAddFunds: yesNo,
  additionalFunds: amount,
  additionalFundsSource: text,
  hasOtherProperties: yesNo,
  otherProperties: list,
  fullName: text,
  phone: text,
  email: text,
  notes: text,
  outcome: z.enum(['specialist', 'conventional', 'shortfall', 'declined']).nullable().optional(),
  outcomeReason: text,
});

export type SaveConversationData = z.infer<typeof saveConversationSchema>;
export type CreateBorrowerCaseData = z.infer<typeof createBorrowerCaseSchema>;
export type SaveIntakeData = z.infer<typeof saveIntakeSchema>;

const idSchema = z.string().min(1).max(64);

// The chatbot makes the conversation id, so it is a short string, not a UUID.
export function parseConversationId(value: unknown): string {
  const result = idSchema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, 'invalid_id', 'conversationId must be 1-64 characters.');
  }
  return result.data;
}
