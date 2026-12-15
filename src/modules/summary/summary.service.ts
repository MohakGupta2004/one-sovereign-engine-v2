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
import type {
  ApplicantRef,
  FinancialRecordRepository,
  FinancialRecordView,
} from '../extract/financial-record.repository';
import type { PropertyRepository } from '../extract/property.repository';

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
};

export type ExecutiveSummary = {
  case: Case;
  applicants: ApplicantSummary[];
  properties: Property[];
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

    return { case: caseRow, applicants, properties };
  }
}
