import { z } from 'zod';

import { AppError } from '../../errors/app-error';

const MIN_NAME_LENGTH = 1;
const MIN_APPLICANTS = 1;

const dealTypeSchema = z.enum(['LAND', 'HOUSE']);
const transactionTypeSchema = z.enum(['PURCHASE', 'REFINANCE']);
const purchaseTypeSchema = z.enum(['INDIVIDUAL', 'ASSIGNMENT']);
const caseStatusSchema = z.enum(['OPEN', 'CLOSED']);
const assignmentRoleSchema = z.enum(['ASSIGNOR', 'ASSIGNEE']);

// Canadian bureau scores (Equifax, TransUnion) run 300-900.
export const MIN_CREDIT_SCORE = 300;
export const MAX_CREDIT_SCORE = 900;

// Money arrives as a plain number; percentages are numbers like 65 = 65%.
const moneySchema = z.number().nonnegative();
const percentSchema = z.number().positive().max(100).multipleOf(0.01);

// The JSON list columns. The same schemas check a PATCH body and a stored value.
export const mortgageSchema = z.object({
  position: z.enum(['FIRST', 'SECOND', 'OTHER']),
  lender: z.string().nullable(),
  balance: moneySchema.nullable(),
  staysInPlace: z.boolean().nullable(),
});

const budgetItemSchema = z.object({ item: z.string(), cost: moneySchema });

const builderProjectSchema = z.object({
  completed: z.string().nullable(),
  type: z.string().nullable(),
  address: z.string().nullable(),
  value: moneySchema.nullable(),
});

export const mortgageListSchema = z.array(mortgageSchema);
export const budgetListSchema = z.array(budgetItemSchema);
export const builderProjectListSchema = z.array(builderProjectSchema);

export const createCaseSchema = z.object({
  caseName: z.string().min(MIN_NAME_LENGTH),
  noOfApplicant: z.number().int().min(MIN_APPLICANTS),
  dealType: dealTypeSchema.optional(),
  transactionType: transactionTypeSchema.optional(),
  purchaseType: purchaseTypeSchema.optional(),
  isConstruction: z.boolean().optional(),
});

export const updateCaseSchema = z.object({
  caseName: z.string().min(MIN_NAME_LENGTH).optional(),
  noOfApplicant: z.number().int().min(MIN_APPLICANTS).optional(),
  dealType: dealTypeSchema.optional(),
  transactionType: transactionTypeSchema.optional(),
  purchaseType: purchaseTypeSchema.optional(),
  completionDate: z.coerce.date().nullable().optional(),
  serviceCost: moneySchema.nullable().optional(),
  requestedLoanAmount: moneySchema.nullable().optional(),
  status: caseStatusSchema.optional(),
  isConstruction: z.boolean().optional(),
  mortgageType: z.string().nullable().optional(),
  purpose: z.string().nullable().optional(),
  useOfFunds: z.string().nullable().optional(),
  exitStrategy: z.string().nullable().optional(),
  companyName: z.string().nullable().optional(),
  constructionTimeline: z.string().nullable().optional(),
  subjectRemovalDate: z.coerce.date().nullable().optional(),
  equityInPlace: moneySchema.nullable().optional(),
  assignmentFee: moneySchema.nullable().optional(),
  constructionCost: moneySchema.nullable().optional(),
  targetLtv: percentSchema.nullable().optional(),
  landLtv: percentSchema.nullable().optional(),
  costLtv: percentSchema.nullable().optional(),
  constructionBudget: budgetListSchema.optional(),
  builderProjects: builderProjectListSchema.optional(),
});

export const updateApplicationSchema = z.object({
  name: z.string().min(MIN_NAME_LENGTH).optional(),
  annualIncome: z.number().nullable().optional(),
  taxYear: z.number().int().nullable().optional(),
  creditScore: z.number().int().min(MIN_CREDIT_SCORE).max(MAX_CREDIT_SCORE).nullable().optional(),
  assignmentRole: assignmentRoleSchema.nullable().optional(),
  totalAssets: moneySchema.nullable().optional(),
  totalLiabilities: moneySchema.nullable().optional(),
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
  asCompletedValue: moneySchema.nullable().optional(),
  asCompletedIncludesGst: z.boolean().nullable().optional(),
  landValue: moneySchema.nullable().optional(),
  monthlyRent: moneySchema.nullable().optional(),
  appraiser: z.string().nullable().optional(),
  tenant: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  lotSize: z.number().nonnegative().nullable().optional(),
  livingSpace: z.number().nonnegative().nullable().optional(),
  yearBuilt: z.number().int().positive().max(3000).nullable().optional(),
  bedrooms: z.number().int().nonnegative().max(1000).nullable().optional(),
  bathrooms: z.number().nonnegative().max(999).nullable().optional(),
  existingMortgages: mortgageListSchema.optional(),
});

export type Mortgage = z.infer<typeof mortgageSchema>;
export type BudgetItem = z.infer<typeof budgetItemSchema>;
export type BuilderProject = z.infer<typeof builderProjectSchema>;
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
