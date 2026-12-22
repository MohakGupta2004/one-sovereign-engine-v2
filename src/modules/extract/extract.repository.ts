import type {
  Application,
  AssignmentRole,
  Case,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client';
import { planMerge } from './applicant-merge';
import type { ApplicationUpdateData, CaseUpdateData, CreateCaseData } from './extract.schemas';

export type CreditScoreUpdate = { applicationId: string; creditScore: number };

export type AnnualIncomeUpdate = { applicationId: string; annualIncome: number; taxYear: number };

export type NewApplication = { name: string; assignmentRole: AssignmentRole | null };

// `changed` = a person was added or removed.
export type MergeResult = { applications: Application[]; changed: boolean };

// Services depend on this type, so tests can pass an in-memory fake.
export type ExtractRepository = {
  createCase(data: CreateCaseData): Promise<Case>;
  listCases(): Promise<Case[]>;
  findCase(caseId: string): Promise<Case | null>;
  updateCase(caseId: string, data: CaseUpdateData): Promise<Case>;
  deleteCase(caseId: string): Promise<void>;
  countApplications(caseId: string): Promise<number>;
  createApplications(caseId: string, applicants: NewApplication[]): Promise<Application[]>;
  listApplications(caseId: string): Promise<Application[]>;
  findApplication(applicationId: string): Promise<Application | null>;
  updateApplication(applicationId: string, data: ApplicationUpdateData): Promise<Application>;
  deleteApplication(applicationId: string): Promise<void>;
  updateCreditScores(updates: CreditScoreUpdate[]): Promise<void>;
  updateAnnualIncomes(updates: AnnualIncomeUpdate[]): Promise<Application[]>;
  addCaseCost(caseId: string, cost: number): Promise<void>;
  mergeApplicants(caseId: string, people: NewApplication[]): Promise<MergeResult>;
};

export class PrismaExtractRepository implements ExtractRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  createCase(data: CreateCaseData) {
    return this.prisma.case.create({
      data: {
        caseName: data.caseName,
        noOfApplicant: data.noOfApplicant,
        dealType: data.dealType,
        transactionType: data.transactionType,
        purchaseType: data.purchaseType,
        isConstruction: data.isConstruction,
      },
    });
  }

  listCases() {
    return this.prisma.case.findMany();
  }

  findCase(caseId: string) {
    return this.prisma.case.findUnique({ where: { caseId } });
  }

  updateCase(caseId: string, data: CaseUpdateData) {
    return this.prisma.case.update({ where: { caseId }, data });
  }

  // One transaction, children first. Financial records and applicant links would also go by the
  // database's ON DELETE CASCADE, but deleting them here keeps the case delete complete even if
  // that rule ever changes.
  async deleteCase(caseId: string) {
    const ofCase = { application: { caseId } };
    await this.prisma.$transaction([
      this.prisma.applicantMapping.deleteMany({
        where: { OR: [{ primaryApplicant: { caseId } }, { secondaryApplicant: { caseId } }] },
      }),
      this.prisma.financialRecord.deleteMany({ where: ofCase }),
      this.prisma.application.deleteMany({ where: { caseId } }),
      this.prisma.property.deleteMany({ where: { caseId } }),
      this.prisma.caseIntake.deleteMany({ where: { caseId } }),
      this.prisma.document.deleteMany({ where: { caseId } }),
      this.prisma.documentRequest.deleteMany({ where: { caseId } }),
      this.prisma.pipelineStep.deleteMany({ where: { caseId } }),
      this.prisma.notification.deleteMany({ where: { caseId } }),
      this.prisma.conversation.updateMany({ where: { caseId }, data: { caseId: null } }),
      this.prisma.case.delete({ where: { caseId } }),
    ]);
  }

  countApplications(caseId: string) {
    return this.prisma.application.count({ where: { caseId } });
  }

  async createApplications(caseId: string, applicants: NewApplication[]) {
    await this.prisma.application.createMany({
      data: applicants.map((applicant) => ({
        name: applicant.name,
        caseId,
        assignmentRole: applicant.assignmentRole,
      })),
    });
    return this.listApplications(caseId);
  }

  listApplications(caseId: string) {
    return this.prisma.application.findMany({
      where: { caseId },
      orderBy: { applicationId: 'asc' },
    });
  }

  // One transaction, so a failure never leaves the case with half of its people.
  async mergeApplicants(caseId: string, people: NewApplication[]) {
    const changed = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.application.findMany({ where: { caseId } });
      const plan = planMerge(existing, people);

      for (const row of plan.keep) {
        await tx.application.update({
          where: { applicationId: row.applicationId },
          data: { assignmentRole: row.assignmentRole },
        });
      }
      await tx.application.createMany({
        data: plan.create.map((person) => ({ ...person, caseId })),
      });
      // Their financial records and applicant links go by ON DELETE CASCADE.
      await tx.application.deleteMany({ where: { applicationId: { in: plan.deleteIds } } });

      return plan.create.length > 0 || plan.deleteIds.length > 0;
    });
    const applications = await this.listApplications(caseId);
    return { applications, changed };
  }

  findApplication(applicationId: string) {
    return this.prisma.application.findUnique({ where: { applicationId } });
  }

  updateApplication(applicationId: string, data: ApplicationUpdateData) {
    return this.prisma.application.update({ where: { applicationId }, data });
  }

  async deleteApplication(applicationId: string) {
    await this.prisma.application.delete({ where: { applicationId } });
  }

  async updateCreditScores(updates: CreditScoreUpdate[]) {
    const operations: Prisma.PrismaPromise<Application>[] = [];
    for (const update of updates) {
      operations.push(
        this.prisma.application.update({
          where: { applicationId: update.applicationId },
          data: { creditScore: update.creditScore },
        }),
      );
    }
    await this.prisma.$transaction(operations);
  }

  async updateAnnualIncomes(updates: AnnualIncomeUpdate[]) {
    const operations: Prisma.PrismaPromise<Application>[] = [];
    for (const update of updates) {
      operations.push(
        this.prisma.application.update({
          where: { applicationId: update.applicationId },
          data: { annualIncome: update.annualIncome, taxYear: update.taxYear },
        }),
      );
    }
    return this.prisma.$transaction(operations);
  }

  // increment is atomic, so parallel API calls on one case don't lose cost.
  async addCaseCost(caseId: string, cost: number) {
    await this.prisma.case.update({ where: { caseId }, data: { aiCost: { increment: cost } } });
  }
}
