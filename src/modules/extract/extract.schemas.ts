import { z } from 'zod';

import { AppError } from '../../errors/app-error';

const MIN_NAME_LENGTH = 1;
const MIN_APPLICANTS = 1;

const dealTypeSchema = z.enum(['LAND', 'HOUSE']);
const transactionTypeSchema = z.enum(['PURCHASE', 'REFINANCE']);
const purchaseTypeSchema = z.enum(['INDIVIDUAL', 'ASSIGNMENT']);
const caseStatusSchema = z.enum(['NEW', 'OLD', 'PROCESSING']);
const assignmentRoleSchema = z.enum(['ASSIGNOR', 'ASSIGNEE']);

// Canadian bureau scores (Equifax, TransUnion) run 300-900.
export const MIN_CREDIT_SCORE = 300;
export const MAX_CREDIT_SCORE = 900;

export const createCaseSchema = z.object({
  caseName: z.string().min(MIN_NAME_LENGTH),
  noOfApplicant: z.number().int().min(MIN_APPLICANTS),
  dealType: dealTypeSchema.optional(),
  transactionType: transactionTypeSchema.optional(),
  purchaseType: purchaseTypeSchema.optional(),
});

export const updateCaseSchema = z.object({
  caseName: z.string().min(MIN_NAME_LENGTH).optional(),
  noOfApplicant: z.number().int().min(MIN_APPLICANTS).optional(),
  dealType: dealTypeSchema.optional(),
  transactionType: transactionTypeSchema.optional(),
  purchaseType: purchaseTypeSchema.optional(),
  completionDate: z.coerce.date().optional(),
  serviceCost: z.number().nonnegative().optional(),
  requestedLoanAmount: z.number().nonnegative().optional(),
  status: caseStatusSchema.optional(),
});

export const updateApplicationSchema = z.object({
  name: z.string().min(MIN_NAME_LENGTH).optional(),
  annualIncome: z.number().optional(),
  taxYear: z.number().int().optional(),
  creditScore: z.number().int().min(MIN_CREDIT_SCORE).max(MAX_CREDIT_SCORE).optional(),
  assignmentRole: assignmentRoleSchema.nullable().optional(),
});

const netWorthTypeSchema = z.enum(['INDIVIDUAL', 'COMBINED']);

export const createFinancialRecordSchema = z.object({
  applicationId: z.uuid(),
  netWorthType: netWorthTypeSchema,
  netWorth: z.number().nullable(),
  secondaryApplicantIds: z.array(z.uuid()).default([]),
});

export const updateFinancialRecordSchema = z.object({
  netWorthType: netWorthTypeSchema.optional(),
  netWorth: z.number().nullable().optional(),
  secondaryApplicantIds: z.array(z.uuid()).optional(),
});

export const createPropertySchema = z.object({
  caseId: z.uuid(),
  proposedAddress: z.string().min(MIN_NAME_LENGTH),
  legalAddress: z.string().nullable().default(null),
});

export const updatePropertySchema = z.object({
  proposedAddress: z.string().min(MIN_NAME_LENGTH).optional(),
  legalAddress: z.string().nullable().optional(),
  purchasePrice: z.number().nonnegative().nullable().optional(),
  depositGiven: z.number().nonnegative().nullable().optional(),
  // Dollar amount as a plain number; null means not known yet (stored as TBC).
  valuation: z.number().positive().nullable().optional(),
});

export type CreateCaseData = z.infer<typeof createCaseSchema>;
export type CaseUpdateData = z.infer<typeof updateCaseSchema>;
export type ApplicationUpdateData = z.infer<typeof updateApplicationSchema>;
export type CreateFinancialRecordData = z.infer<typeof createFinancialRecordSchema>;
export type UpdateFinancialRecordData = z.infer<typeof updateFinancialRecordSchema>;
export type CreatePropertyData = z.infer<typeof createPropertySchema>;
export type UpdatePropertyData = z.infer<typeof updatePropertySchema>;

const idSchema = z.uuid();

// Path and query ids arrive as strings; this checks they are UUIDs or throws a 400.
export function parseId(value: unknown, name: string): string {
  const result = idSchema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, 'invalid_id', `${name} must be a UUID.`);
  }
  return result.data;
}
