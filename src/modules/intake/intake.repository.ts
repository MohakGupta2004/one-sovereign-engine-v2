import type {
  Borrower,
  Case,
  CaseIntake,
  DealType,
  IntakeDecision,
  Prisma,
  PrismaClient,
  TransactionType,
} from '../../generated/prisma/client';
import { intakeLocked } from '../borrower/borrower.errors';

// case is null until a broker approves: only then is the case made.
export type IntakeRow = CaseIntake & { borrower: Borrower; case: Case | null };

export type NewPropertyData = {
  proposedAddress: string;
  purchasePrice: number | null;
  depositGiven: number | null;
  valuation: string;
};

// What approving an intake writes: the new case and its executive summary rows.
export type ApprovePlan = {
  caseData: {
    transactionType?: TransactionType;
    dealType?: DealType;
    requestedLoanAmount?: number;
  };
  applicationName: string;
  newProperty: NewPropertyData | null;
};

export type IntakeRepository = {
  list(decision?: IntakeDecision): Promise<IntakeRow[]>;
  find(intakeId: string): Promise<IntakeRow | null>;
  reject(intakeId: string): Promise<IntakeRow>;
  approve(intakeId: string, plan: ApprovePlan): Promise<IntakeRow>;
  // Saves that the consent link was emailed: the time and address of this send, one more in the count.
  recordConsentEmail(intakeId: string, sentTo: string, sentAt: Date): Promise<IntakeRow>;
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

  find(intakeId: string) {
    return this.prisma.caseIntake.findUnique({ where: { intakeId }, include: withBorrowerAndCase });
  }

  // Only the request changes: a rejected request never gets a case.
  async reject(intakeId: string) {
    const claimed = await this.prisma.caseIntake.updateMany({
      where: { intakeId, decision: 'PENDING' },
      data: { decision: 'REJECTED', decidedAt: new Date() },
    });
    if (claimed.count === 0) throw intakeLocked();
    return this.prisma.caseIntake.findUniqueOrThrow({
      where: { intakeId },
      include: withBorrowerAndCase,
    });
  }

  // An email is not a change to the request, so updatedAt (the list's "Updated" and its order) is
  // kept as it was. Prisma only leaves it alone when it is given its current value.
  async recordConsentEmail(intakeId: string, sentTo: string, sentAt: Date) {
    const { updatedAt } = await this.prisma.caseIntake.findUniqueOrThrow({
      where: { intakeId },
      select: { updatedAt: true },
    });
    return this.prisma.caseIntake.update({
      where: { intakeId },
      data: {
        consentEmailedAt: sentAt,
        consentEmailedTo: sentTo,
        consentEmailCount: { increment: 1 },
        updatedAt,
      },
      include: withBorrowerAndCase,
    });
  }

  // One transaction, so the decision and the new case are saved together or not at all.
  approve(intakeId: string, plan: ApprovePlan) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.caseIntake.updateMany({
        where: { intakeId, decision: 'PENDING' },
        data: { decision: 'APPROVED', decidedAt: new Date() },
      });
      if (claimed.count === 0) throw intakeLocked();

      const intake = await tx.caseIntake.findUniqueOrThrow({ where: { intakeId } });
      const newCase = await tx.case.create({
        data: {
          ...plan.caseData,
          caseName: intake.caseName,
          noOfApplicant: 1,
          borrowerId: intake.borrowerId,
        },
      });
      const caseId = newCase.caseId;

      await tx.application.create({ data: { name: plan.applicationName, caseId } });
      if (plan.newProperty) {
        await tx.property.create({ data: { ...plan.newProperty, caseId } });
      }
      return tx.caseIntake.update({
        where: { intakeId },
        data: { caseId },
        include: withBorrowerAndCase,
      });
    });
  }
}
