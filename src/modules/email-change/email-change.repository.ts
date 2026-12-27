import type {
  Borrower,
  Case,
  CaseIntake,
  EmailChangeRequest,
  IntakeDecision,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client';
import { emailChangeLocked } from './email-change.errors';

export type EmailChangeRow = EmailChangeRequest & { borrower: Borrower };

export type ApprovedIntake = CaseIntake & { case: Case | null };

export type NewEmailChange = {
  borrowerId: string;
  oldEmail: string;
  newEmail: string;
  // What the broker's bell says about it.
  message: string;
};

export type CreateEmailChangeResult = { request: EmailChangeRequest; created: boolean };

// Services depend on this type, so tests can pass an in-memory fake.
export type EmailChangeRepository = {
  findBorrower(borrowerId: string): Promise<Borrower | null>;
  // Keeps one pending request per borrower. The same address again changes nothing.
  create(data: NewEmailChange): Promise<CreateEmailChangeResult>;
  // Newest first.
  list(decision?: IntakeDecision): Promise<EmailChangeRow[]>;
  find(emailChangeId: string): Promise<EmailChangeRow | null>;
  accept(emailChangeId: string): Promise<EmailChangeRow>;
  reject(emailChangeId: string): Promise<EmailChangeRow>;
  listApprovedIntakes(borrowerId: string): Promise<ApprovedIntake[]>;
};

export class PrismaEmailChangeRepository implements EmailChangeRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  findBorrower(borrowerId: string) {
    return this.prisma.borrower.findUnique({ where: { borrowerId } });
  }

  // One transaction, so a request is never saved without its notification. A different address
  // gets a new row, never an edit: a broker cannot accept an address they did not see.
  create(data: NewEmailChange) {
    const { borrowerId, oldEmail, newEmail, message } = data;
    return this.prisma.$transaction(async (tx) => {
      const pending = await tx.emailChangeRequest.findFirst({
        where: { borrowerId, decision: 'PENDING' },
      });
      if (pending && pending.newEmail === newEmail) return { request: pending, created: false };

      await tx.emailChangeRequest.deleteMany({ where: { borrowerId, decision: 'PENDING' } });
      const request = await tx.emailChangeRequest.create({
        data: { borrowerId, oldEmail, newEmail },
      });
      await tx.notification.create({ data: { kind: 'EMAIL_CHANGE_REQUESTED', message } });
      return { request, created: true };
    });
  }

  list(decision?: IntakeDecision) {
    const where: Prisma.EmailChangeRequestWhereInput = {};
    if (decision) where.decision = decision;
    return this.prisma.emailChangeRequest.findMany({
      where,
      include: { borrower: true },
      orderBy: [{ createdAt: 'desc' }, { emailChangeId: 'desc' }],
    });
  }

  find(emailChangeId: string) {
    return this.prisma.emailChangeRequest.findUnique({
      where: { emailChangeId },
      include: { borrower: true },
    });
  }

  // One transaction, so the decision and the new address are saved together or not at all.
  accept(emailChangeId: string) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.emailChangeRequest.updateMany({
        where: { emailChangeId, decision: 'PENDING' },
        data: { decision: 'APPROVED', decidedAt: new Date() },
      });
      if (claimed.count === 0) throw emailChangeLocked();

      const request = await tx.emailChangeRequest.findUniqueOrThrow({ where: { emailChangeId } });
      await tx.borrower.update({
        where: { borrowerId: request.borrowerId },
        data: { notificationEmail: request.newEmail },
      });
      // Read after the update, so the borrower carries the new address.
      return tx.emailChangeRequest.findUniqueOrThrow({
        where: { emailChangeId },
        include: { borrower: true },
      });
    });
  }

  async reject(emailChangeId: string) {
    const claimed = await this.prisma.emailChangeRequest.updateMany({
      where: { emailChangeId, decision: 'PENDING' },
      data: { decision: 'REJECTED', decidedAt: new Date() },
    });
    if (claimed.count === 0) throw emailChangeLocked();
    return this.prisma.emailChangeRequest.findUniqueOrThrow({
      where: { emailChangeId },
      include: { borrower: true },
    });
  }

  listApprovedIntakes(borrowerId: string) {
    return this.prisma.caseIntake.findMany({
      where: { borrowerId, decision: 'APPROVED' },
      include: { case: true },
      orderBy: { updatedAt: 'desc' },
    });
  }
}
