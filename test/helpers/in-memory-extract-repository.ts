import { type Application, type Case, Prisma } from '../../src/generated/prisma/client';
import { planMerge } from '../../src/modules/extract/applicant-merge';
import { caseNotFound } from '../../src/modules/extract/extract.errors';
import type {
  AnnualIncomeUpdate,
  CreditScoreUpdate,
  DealStory,
  ExtractRepository,
  NewApplication,
} from '../../src/modules/extract/extract.repository';
import type {
  ApplicationUpdateData,
  CaseUpdateData,
  CreateCaseData,
} from '../../src/modules/extract/extract.schemas';
import { applyUpdate } from './apply-update';

const CASE_MONEY_KEYS = [
  'serviceCost',
  'requestedLoanAmount',
  'equityInPlace',
  'assignmentFee',
  'constructionCost',
  'targetLtv',
  'landLtv',
  'costLtv',
];
const APPLICATION_MONEY_KEYS = ['annualIncome', 'totalAssets', 'totalLiabilities'];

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
      isConstruction: data.isConstruction ?? false,
      mortgageType: null,
      purpose: null,
      useOfFunds: null,
      exitStrategy: null,
      companyName: null,
      constructionTimeline: null,
      subjectRemovalDate: null,
      equityInPlace: null,
      assignmentFee: null,
      constructionCost: null,
      targetLtv: null,
      landLtv: null,
      costLtv: null,
      constructionBudget: [],
      builderProjects: [],
      status: 'OPEN',
      borrowerId: null,
    };
    this.cases.push(row);
    return row;
  }

  async listCases() {
    return this.cases.toReversed();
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

    applyUpdate(row, data, CASE_MONEY_KEYS);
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
        totalAssets: null,
        totalLiabilities: null,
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

  async mergeApplicants(caseId: string, people: NewApplication[]) {
    const plan = planMerge(await this.listApplications(caseId), people);
    for (const row of plan.keep) {
      await this.updateApplication(row.applicationId, { assignmentRole: row.assignmentRole });
    }
    await this.createApplications(caseId, plan.create);
    for (const applicationId of plan.deleteIds) {
      await this.deleteApplication(applicationId);
    }
    const changed = plan.create.length > 0 || plan.deleteIds.length > 0;
    return { applications: await this.listApplications(caseId), changed };
  }

  // Test setup: what the chatbot does when it opens a case for a borrower.
  async setBorrower(caseId: string, borrowerId: string) {
    const row = await this.findCase(caseId);
    if (!row) throw new Error(`no case ${caseId}`);
    row.borrowerId = borrowerId;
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

    applyUpdate(row, data, APPLICATION_MONEY_KEYS);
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

  async fillDealStory(caseId: string, story: DealStory) {
    const row = await this.findCase(caseId);
    if (!row) throw caseNotFound();
    if (story.purpose && !row.purpose) row.purpose = story.purpose;
    if (story.useOfFunds && !row.useOfFunds) row.useOfFunds = story.useOfFunds;
    if (story.exitStrategy && !row.exitStrategy) row.exitStrategy = story.exitStrategy;
    return row;
  }

  async addCaseCost(caseId: string, cost: number) {
    const row = await this.findCase(caseId);
    if (!row) throw new Error(`no case ${caseId}`);
    row.aiCost = row.aiCost.plus(cost);
  }
}
