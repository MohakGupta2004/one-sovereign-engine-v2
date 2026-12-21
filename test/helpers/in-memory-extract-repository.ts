import { type Application, type Case, Prisma } from '../../src/generated/prisma/client';
import type {
  AnnualIncomeUpdate,
  CreditScoreUpdate,
  ExtractRepository,
  NewApplication,
} from '../../src/modules/extract/extract.repository';
import type {
  ApplicationUpdateData,
  CaseUpdateData,
  CreateCaseData,
} from '../../src/modules/extract/extract.schemas';

export class InMemoryExtractRepository implements ExtractRepository {
  private cases: Case[] = [];
  private applications: Application[] = [];

  async createCase(data: CreateCaseData) {
    const row: Case = {
      caseId: Bun.randomUUIDv7(),
      caseName: data.caseName,
      noOfApplicant: data.noOfApplicant,
      dealType: data.dealType ?? 'LAND',
      transactionType: data.transactionType ?? 'PURCHASE',
      purchaseType: data.purchaseType ?? 'INDIVIDUAL',
      completionDate: null,
      serviceCost: null,
      requestedLoanAmount: null,
      aiCost: new Prisma.Decimal(0),
      status: 'OLD',
      borrowerId: null,
    };
    this.cases.push(row);
    return row;
  }

  async listCases() {
    return this.cases;
  }

  async findCase(caseId: string) {
    for (const row of this.cases) {
      if (row.caseId === caseId) return row;
    }
    return null;
  }

  async updateCase(caseId: string, data: CaseUpdateData) {
    const row = await this.findCase(caseId);
    if (!row) throw new Error(`no case ${caseId}`);

    if (data.caseName !== undefined) row.caseName = data.caseName;
    if (data.noOfApplicant !== undefined) row.noOfApplicant = data.noOfApplicant;
    if (data.dealType !== undefined) row.dealType = data.dealType;
    if (data.transactionType !== undefined) row.transactionType = data.transactionType;
    if (data.purchaseType !== undefined) row.purchaseType = data.purchaseType;
    if (data.completionDate !== undefined) row.completionDate = data.completionDate;
    if (data.serviceCost !== undefined) row.serviceCost = new Prisma.Decimal(data.serviceCost);
    if (data.requestedLoanAmount !== undefined) {
      row.requestedLoanAmount = new Prisma.Decimal(data.requestedLoanAmount);
    }
    if (data.status !== undefined) row.status = data.status;
    return row;
  }

  async deleteCase(caseId: string) {
    const remainingCases: Case[] = [];
    for (const row of this.cases) {
      if (row.caseId !== caseId) remainingCases.push(row);
    }
    this.cases = remainingCases;

    const remainingApplications: Application[] = [];
    for (const row of this.applications) {
      if (row.caseId !== caseId) remainingApplications.push(row);
    }
    this.applications = remainingApplications;
  }

  async countApplications(caseId: string) {
    let count = 0;
    for (const row of this.applications) {
      if (row.caseId === caseId) count++;
    }
    return count;
  }

  async createApplications(caseId: string, applicants: NewApplication[]) {
    for (const applicant of applicants) {
      const row: Application = {
        applicationId: Bun.randomUUIDv7(),
        name: applicant.name,
        creditScore: null,
        annualIncome: null,
        taxYear: null,
        assignmentRole: applicant.assignmentRole,
        caseId,
      };
      this.applications.push(row);
    }
    return this.listApplications(caseId);
  }

  async listApplications(caseId: string) {
    const rows: Application[] = [];
    for (const row of this.applications) {
      if (row.caseId === caseId) rows.push(row);
    }
    return rows;
  }

  async findApplication(applicationId: string) {
    for (const row of this.applications) {
      if (row.applicationId === applicationId) return row;
    }
    return null;
  }

  async updateApplication(applicationId: string, data: ApplicationUpdateData) {
    const row = await this.findApplication(applicationId);
    if (!row) throw new Error(`no application ${applicationId}`);

    if (data.name !== undefined) row.name = data.name;
    if (data.annualIncome !== undefined) row.annualIncome = new Prisma.Decimal(data.annualIncome);
    if (data.taxYear !== undefined) row.taxYear = data.taxYear;
    if (data.creditScore !== undefined) row.creditScore = data.creditScore;
    if (data.assignmentRole !== undefined) row.assignmentRole = data.assignmentRole;
    return row;
  }

  async deleteApplication(applicationId: string) {
    const remaining: Application[] = [];
    for (const row of this.applications) {
      if (row.applicationId !== applicationId) remaining.push(row);
    }
    this.applications = remaining;
  }

  async updateCreditScores(updates: CreditScoreUpdate[]) {
    for (const update of updates) {
      const row = await this.findApplication(update.applicationId);
      if (!row) throw new Error(`no application ${update.applicationId}`);
      row.creditScore = update.creditScore;
    }
  }

  async updateAnnualIncomes(updates: AnnualIncomeUpdate[]) {
    const rows: Application[] = [];
    for (const update of updates) {
      const row = await this.findApplication(update.applicationId);
      if (!row) throw new Error(`no application ${update.applicationId}`);
      row.annualIncome = new Prisma.Decimal(update.annualIncome);
      row.taxYear = update.taxYear;
      rows.push(row);
    }
    return rows;
  }

  async addCaseCost(caseId: string, cost: number) {
    const row = await this.findCase(caseId);
    if (!row) throw new Error(`no case ${caseId}`);
    row.aiCost = row.aiCost.plus(cost);
  }
}
