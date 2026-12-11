import { z } from 'zod';

import { AppError } from '../../errors/app-error';

const MIN_NAME_LENGTH = 1;
const MIN_APPLICANTS = 1;

export const createCaseSchema = z.object({
  caseName: z.string().min(MIN_NAME_LENGTH),
  noOfApplicant: z.number().int().min(MIN_APPLICANTS),
});

export const updateCaseSchema = z.object({
  caseName: z.string().min(MIN_NAME_LENGTH).optional(),
  noOfApplicant: z.number().int().min(MIN_APPLICANTS).optional(),
  completionDate: z.coerce.date().optional(),
  purchasePrice: z.number().nonnegative().optional(),
  depositGiven: z.number().nonnegative().optional(),
  serviceCost: z.number().nonnegative().optional(),
  requestedLoanAmount: z.number().nonnegative().optional(),
});

export const updateApplicationSchema = z.object({
  name: z.string().min(MIN_NAME_LENGTH).optional(),
  netWorth: z.number().optional(),
  annualIncome: z.number().optional(),
  creditScore: z.number().int().optional(),
});

export type CaseUpdateData = z.infer<typeof updateCaseSchema>;
export type ApplicationUpdateData = z.infer<typeof updateApplicationSchema>;

const idSchema = z.uuid();

// Path and query ids arrive as strings; this checks they are UUIDs or throws a 400.
export function parseId(value: unknown, name: string): string {
  const result = idSchema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, 'invalid_id', `${name} must be a UUID.`);
  }
  return result.data;
}
