import type { DocumentType } from '../../generated/prisma/client';
import { type Template, isConstructionTemplate, isRefinanceTemplate } from '../summary/template';

export type ExtractableType = Exclude<DocumentType, 'CONSENT' | 'OTHER'>;
export type RequestableType = Exclude<DocumentType, 'CONSENT' | 'CREDIT_BUREAU' | 'APPRAISAL'>;

export type RequestItem = { type: DocumentType; required: boolean };
// An upload field the broker named. Its files are stored with type OTHER.
export type CustomRequest = { id: string; label: string; required: boolean };
// Without an id the field is new.
export type CustomRequestInput = { id?: string; label: string; required: boolean };

export const DOCUMENT_TYPES = [
  'APPLICATION',
  'CREDIT_BUREAU',
  'ANNUAL_INCOME',
  'NET_WORTH',
  'APPRAISAL',
  'PURCHASE_CONTRACT',
  'MORTGAGE_STATEMENT',
  'RENT_SCHEDULE',
  'CONSTRUCTION_BUDGET',
  'BUILDER_BIO',
  'CONSENT',
  'OTHER',
] as const;

// What the borrower can be asked for. Not the credit bureau or the appraisal: the broker gets
// those once the borrower's documents are in (the credit report with the signed consent, the
// appraisal from the appraiser).
export const REQUESTABLE_TYPES: RequestableType[] = [
  'APPLICATION',
  'ANNUAL_INCOME',
  'NET_WORTH',
  'PURCHASE_CONTRACT',
  'MORTGAGE_STATEMENT',
  'RENT_SCHEDULE',
  'CONSTRUCTION_BUDGET',
  'BUILDER_BIO',
  'OTHER',
];

// Stages run one after another; the types inside a stage run together.
// Applicants must exist before their documents are read, and properties before the contract,
// mortgage statements and rent schedule.
export const PIPELINE_STAGES: ExtractableType[][] = [
  ['APPLICATION'],
  [
    'CREDIT_BUREAU',
    'ANNUAL_INCOME',
    'NET_WORTH',
    'APPRAISAL',
    'CONSTRUCTION_BUDGET',
    'BUILDER_BIO',
  ],
  ['PURCHASE_CONTRACT', 'MORTGAGE_STATEMENT', 'RENT_SCHEDULE'],
];

export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  APPLICATION: 'Application',
  CREDIT_BUREAU: 'Credit bureau',
  ANNUAL_INCOME: 'Annual income',
  NET_WORTH: 'Net worth',
  APPRAISAL: 'Appraisal',
  PURCHASE_CONTRACT: 'Purchase contract',
  MORTGAGE_STATEMENT: 'Mortgage statement',
  RENT_SCHEDULE: 'Rent schedule',
  CONSTRUCTION_BUDGET: 'Construction budget',
  BUILDER_BIO: 'Builder bio',
  CONSENT: 'Consent',
  OTHER: 'Other',
};

// What the borrower reads in our emails: the same wording as their documents page.
export const BORROWER_DOCUMENT_LABELS: Record<DocumentType, string> = {
  APPLICATION: 'Mortgage application',
  CREDIT_BUREAU: 'Credit report',
  ANNUAL_INCOME: 'T1 or Notice of Assessment',
  NET_WORTH: 'Net worth statement',
  APPRAISAL: 'Property appraisal',
  PURCHASE_CONTRACT: 'Purchase contract',
  MORTGAGE_STATEMENT: 'Existing mortgage statement',
  RENT_SCHEDULE: 'Rent schedule or lease',
  CONSTRUCTION_BUDGET: 'Construction budget',
  BUILDER_BIO: "Builder's project history",
  CONSENT: 'Signed consent',
  OTHER: 'Other documents',
};

// Some documents only belong to some loan types.
function isOffered(type: DocumentType, template: Template): boolean {
  if (type === 'PURCHASE_CONTRACT') return !isRefinanceTemplate(template);
  if (type === 'MORTGAGE_STATEMENT') return isRefinanceTemplate(template);
  if (type === 'RENT_SCHEDULE') return !isConstructionTemplate(template);
  if (type === 'CONSTRUCTION_BUDGET' || type === 'BUILDER_BIO') {
    return isConstructionTemplate(template);
  }
  return true;
}

// In pipeline order.
export function extractableTypes(template: Template): ExtractableType[] {
  const types: ExtractableType[] = [];
  for (const stage of PIPELINE_STAGES) {
    for (const type of stage) {
      if (isOffered(type, template)) types.push(type);
    }
  }
  return types;
}

// Used until the broker saves their own list.
export function defaultRequests(template: Template): RequestItem[] {
  const requests: RequestItem[] = [];
  for (const type of REQUESTABLE_TYPES) {
    if (!isOffered(type, template)) continue;
    requests.push({ type, required: type === 'APPLICATION' });
  }
  return requests;
}
