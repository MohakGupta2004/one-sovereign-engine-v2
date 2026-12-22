import type { TransactionType } from '../../generated/prisma/client';

export type Template = 'PURCHASE' | 'REFINANCE' | 'CONSTRUCTION' | 'CONSTRUCTION_REFINANCE';

// The loan type of a case. It decides the summary layout and which documents are read.
export function getTemplate(transactionType: TransactionType, isConstruction: boolean): Template {
  if (isConstruction) {
    if (transactionType === 'REFINANCE') return 'CONSTRUCTION_REFINANCE';
    return 'CONSTRUCTION';
  }
  return transactionType;
}

export function isConstructionTemplate(template: Template): boolean {
  return template === 'CONSTRUCTION' || template === 'CONSTRUCTION_REFINANCE';
}

export function isRefinanceTemplate(template: Template): boolean {
  return template === 'REFINANCE' || template === 'CONSTRUCTION_REFINANCE';
}
