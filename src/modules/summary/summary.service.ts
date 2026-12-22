import type {
  Application,
  AssignmentRole,
  Case,
  NetWorthType,
  Property,
} from '../../generated/prisma/client';
import { Prisma } from '../../generated/prisma/client';
import { caseNotFound } from '../extract/extract.errors';
import type { ExtractRepository } from '../extract/extract.repository';
import { budgetListSchema, mortgageListSchema } from '../extract/extract.schemas';
import type {
  ApplicantRef,
  FinancialRecordRepository,
  FinancialRecordView,
} from '../extract/financial-record.repository';
import type { PropertyRepository } from '../extract/property.repository';
import {
  type Figures,
  type PropertyFacts,
  asCompletedExGst,
  buildingAge,
  calculateFigures,
  netWorthFromTotals,
  propertyLoan,
  sumKnown,
  yearlyRent,
} from './calculations';
import { type Template, getTemplate } from './template';

export type SummaryRole = 'PRIMARY' | 'SECONDARY' | 'INDIVIDUAL';

export type ApplicantFinancialRecord = {
  financialRecordId: string;
  netWorthType: NetWorthType;
  netWorth: Prisma.Decimal | null;
};

export type ApplicantSummary = {
  applicationId: string;
  name: string;
  creditScore: number | null;
  annualIncome: Prisma.Decimal | null;
  taxYear: number | null;
  role: SummaryRole;
  assignmentRole: AssignmentRole | null;
  primaryApplicantId: string | null;
  secondaryApplicants: ApplicantRef[];
  financialRecord: ApplicantFinancialRecord | null;
  combinedAnnualIncome: Prisma.Decimal | null;
  netWorth: Prisma.Decimal | null;
  netWorthSource: 'PNW' | 'APPLICATION' | null;
};

export type PropertySummary = Property & {
  loanAmount: Prisma.Decimal | null;
  age: number | null;
  yearlyRent: Prisma.Decimal | null;
  asCompletedExGst: Prisma.Decimal | null;
};

export type SummaryFigures = Figures & {
  combinedAnnualIncome: Prisma.Decimal | null;
  combinedMonthlyRent: Prisma.Decimal | null;
  combinedYearlyRent: Prisma.Decimal | null;
};

export type ExecutiveSummary = {
  case: Case;
  template: Template;
  figures: SummaryFigures;
  applicants: ApplicantSummary[];
  properties: PropertySummary[];
};

function findRecordOf(applicationId: string, views: FinancialRecordView[]) {
  for (const view of views) {
    if (view.applicationId === applicationId) return view;
  }
  return null;
}

function findPrimaryOf(applicationId: string, views: FinancialRecordView[]) {
  for (const view of views) {
    for (const secondary of view.secondaryApplicants) {
      if (secondary.applicationId === applicationId) return view.applicationId;
    }
  }
  return null;
}

function findApplication(applicationId: string, applications: Application[]) {
  for (const application of applications) {
    if (application.applicationId === applicationId) return application;
  }
  return null;
}

// Sums the primary and every secondary income. Null incomes are skipped; all null means null.
function addIncomes(
  primary: Application,
  secondaryApplicants: ApplicantRef[],
  applications: Application[],
): Prisma.Decimal | null {
  let total: Prisma.Decimal | null = null;

  if (primary.annualIncome !== null) {
    total = primary.annualIncome;
  }

  for (const ref of secondaryApplicants) {
    const secondary = findApplication(ref.applicationId, applications);
    if (!secondary) continue;
    if (secondary.annualIncome === null) continue;

    if (total === null) {
      total = secondary.annualIncome;
    } else {
      total = total.plus(secondary.annualIncome);
    }
  }

  return total;
}

function getRole(
  record: FinancialRecordView | null,
  primaryApplicantId: string | null,
): SummaryRole {
  if (primaryApplicantId !== null) return 'SECONDARY';
  if (record !== null && record.secondaryApplicants.length > 0) return 'PRIMARY';
  return 'INDIVIDUAL';
}

function buildApplicant(
  application: Application,
  applications: Application[],
  views: FinancialRecordView[],
): ApplicantSummary {
  const record = findRecordOf(application.applicationId, views);
  const primaryApplicantId = findPrimaryOf(application.applicationId, views);
  const role = getRole(record, primaryApplicantId);

  const secondaryApplicants: ApplicantRef[] = [];
  let financialRecord: ApplicantFinancialRecord | null = null;
  if (record !== null) {
    for (const secondary of record.secondaryApplicants) {
      secondaryApplicants.push(secondary);
    }
    financialRecord = {
      financialRecordId: record.financialRecordId,
      netWorthType: record.netWorthType,
      netWorth: record.netWorth,
    };
  }

  let combinedAnnualIncome: Prisma.Decimal | null = null;
  if (role === 'INDIVIDUAL') {
    combinedAnnualIncome = application.annualIncome;
  }
  if (role === 'PRIMARY') {
    combinedAnnualIncome = addIncomes(application, secondaryApplicants, applications);
  }

  let netWorth: Prisma.Decimal | null = null;
  let netWorthSource: 'PNW' | 'APPLICATION' | null = null;
  if (record !== null) {
    netWorth = record.netWorth;
    if (netWorth !== null) netWorthSource = 'PNW';
  } else if (!isOnCombinedRecord(application.applicationId, views)) {
    netWorth = netWorthFromTotals(application.totalAssets, application.totalLiabilities);
    if (netWorth !== null) netWorthSource = 'APPLICATION';
  }

  return {
    applicationId: application.applicationId,
    name: application.name,
    creditScore: application.creditScore,
    annualIncome: application.annualIncome,
    taxYear: application.taxYear,
    role,
    assignmentRole: application.assignmentRole,
    primaryApplicantId,
    secondaryApplicants,
    financialRecord,
    combinedAnnualIncome,
    netWorth,
    netWorthSource,
  };
}

// A secondary on a PNW record is already counted in the primary's statement.
function isOnCombinedRecord(applicationId: string, views: FinancialRecordView[]) {
  return findPrimaryOf(applicationId, views) !== null;
}

function toPropertyFacts(property: Property): PropertyFacts {
  return {
    purchasePrice: property.purchasePrice,
    valuation: property.valuation,
    asCompletedValue: property.asCompletedValue,
    asCompletedIncludesGst: property.asCompletedIncludesGst,
    landValue: property.landValue,
    existingMortgages: mortgageListSchema.parse(property.existingMortgages),
  };
}

function buildPropertySummary(
  property: Property,
  caseRow: Case,
  template: Template,
): PropertySummary {
  let loanAmount: Prisma.Decimal | null = null;
  if (template === 'REFINANCE') {
    loanAmount = propertyLoan(toPropertyFacts(property), caseRow.targetLtv);
  }

  return {
    ...property,
    loanAmount,
    age: buildingAge(new Date().getFullYear(), property.yearBuilt, template),
    yearlyRent: yearlyRent(property.monthlyRent),
    asCompletedExGst: asCompletedExGst(property.asCompletedValue, property.asCompletedIncludesGst),
  };
}

function buildFigures(
  caseRow: Case,
  template: Template,
  applications: Application[],
  properties: Property[],
): SummaryFigures {
  const figures = calculateFigures(
    {
      template,
      targetLtv: caseRow.targetLtv,
      landLtv: caseRow.landLtv,
      costLtv: caseRow.costLtv,
      requestedLoanAmount: caseRow.requestedLoanAmount,
      constructionCost: caseRow.constructionCost,
      constructionBudget: budgetListSchema.parse(caseRow.constructionBudget),
    },
    properties.map(toPropertyFacts),
  );
  const monthlyRent = sumKnown(properties.map((property) => property.monthlyRent));

  return {
    ...figures,
    combinedAnnualIncome: sumKnown(applications.map((application) => application.annualIncome)),
    combinedMonthlyRent: monthlyRent,
    combinedYearlyRent: yearlyRent(monthlyRent),
  };
}

export class SummaryService {
  private extractRepository: ExtractRepository;
  private financialRecordRepository: FinancialRecordRepository;
  private propertyRepository: PropertyRepository;

  constructor(
    extractRepository: ExtractRepository,
    financialRecordRepository: FinancialRecordRepository,
    propertyRepository: PropertyRepository,
  ) {
    this.extractRepository = extractRepository;
    this.financialRecordRepository = financialRecordRepository;
    this.propertyRepository = propertyRepository;
  }

  async getSummary(caseId: string): Promise<ExecutiveSummary> {
    const caseRow = await this.extractRepository.findCase(caseId);
    if (!caseRow) throw caseNotFound();

    const applications = await this.extractRepository.listApplications(caseId);
    const views = await this.financialRecordRepository.listByCase(caseId);
    const properties = await this.propertyRepository.listByCase(caseId);

    const applicants: ApplicantSummary[] = [];
    for (const application of applications) {
      applicants.push(buildApplicant(application, applications, views));
    }

    const template = getTemplate(caseRow.transactionType, caseRow.isConstruction);
    const figures = buildFigures(caseRow, template, applications, properties);
    const propertySummaries = properties.map((property) =>
      buildPropertySummary(property, caseRow, template),
    );

    return { case: caseRow, template, figures, applicants, properties: propertySummaries };
  }
}
