import type {
  Application,
  Borrower,
  Case,
  CaseIntake,
  DealType,
  IntakeDecision,
  Prisma,
  PrismaClient,
  Property,
  TransactionType,
} from '../../generated/prisma/client';
import { intakeLocked } from '../borrower/borrower.errors';

export type IntakeRow = CaseIntake & { borrower: Borrower; case: Case };

export type CaseForApproval = Case & { applications: Application[]; properties: Property[] };

export type NewPropertyData = {
  proposedAddress: string;
  purchasePrice: number | null;
  depositGiven: number | null;
  valuation: string;
};

// What approving an intake writes into the executive summary tables.
export type ApprovePlan = {
  caseData: {
    transactionType?: TransactionType;
    dealType?: DealType;
    requestedLoanAmount?: number;
  };
  applicationName: string | null;
  newProperty: NewPropertyData | null;
  propertyId: string | null;
  propertyData: { purchasePrice?: number; depositGiven?: number; valuation?: string };
};

export type IntakeRepository = {
  list(decision?: IntakeDecision): Promise<IntakeRow[]>;
  find(caseId: string): Promise<IntakeRow | null>;
  findCaseForApproval(caseId: string): Promise<CaseForApproval | null>;
  reject(caseId: string): Promise<IntakeRow>;
  approve(caseId: string, plan: ApprovePlan): Promise<IntakeRow>;
};

const withBorrowerAndCase = { borrower: true, case: true };

export class PrismaIntakeRepository implements IntakeRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  list(decision?: IntakeDecision) {
    const where: Prisma.CaseIntakeWhereInput = {};
    if (decision) where.decision = decision;
    return this.prisma.caseIntake.findMany({
      where,
      include: withBorrowerAndCase,
      orderBy: { updatedAt: 'desc' },
    });
  }

  find(caseId: string) {
    return this.prisma.caseIntake.findUnique({ where: { caseId }, include: withBorrowerAndCase });
  }

  findCaseForApproval(caseId: string) {
    return this.prisma.case.findUnique({
      where: { caseId },
      include: { applications: true, properties: true },
    });
  }

  reject(caseId: string) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.caseIntake.updateMany({
        where: { caseId, decision: 'PENDING' },
        data: { decision: 'REJECTED', decidedAt: new Date() },
      });
      if (claimed.count === 0) throw intakeLocked();

      await tx.case.update({ where: { caseId }, data: { status: 'OLD' } });
      return tx.caseIntake.findUniqueOrThrow({ where: { caseId }, include: withBorrowerAndCase });
    });
  }

  // One transaction, so a half-filled executive summary can never be saved.
  approve(caseId: string, plan: ApprovePlan) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.caseIntake.updateMany({
        where: { caseId, decision: 'PENDING' },
        data: { decision: 'APPROVED', decidedAt: new Date() },
      });
      if (claimed.count === 0) throw intakeLocked();

      await tx.case.update({
        where: { caseId },
        data: { ...plan.caseData, status: 'PROCESSING' },
      });
      if (plan.applicationName) {
        await tx.application.create({ data: { name: plan.applicationName, caseId } });
      }
      if (plan.newProperty) {
        await tx.property.create({ data: { ...plan.newProperty, caseId } });
      }
      if (plan.propertyId) {
        await tx.property.update({
          where: { propertyId: plan.propertyId },
          data: plan.propertyData,
        });
      }
      return tx.caseIntake.findUniqueOrThrow({ where: { caseId }, include: withBorrowerAndCase });
    });
  }
}
