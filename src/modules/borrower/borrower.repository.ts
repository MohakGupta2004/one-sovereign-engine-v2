import {
  type Borrower,
  type Case,
  type CaseIntake,
  type Conversation,
  Prisma,
  type PrismaClient,
} from '../../generated/prisma/client';
import type { CreateBorrowerCaseData, SaveIntakeData } from './borrower.schemas';

export type SaveConversationInput = {
  title: string;
  messages: Prisma.InputJsonValue;
  lead: Prisma.InputJsonValue | null;
};

export type NewCaseResult = {
  caseId: string;
  created: boolean;
};

export type OwnIntakeRow = CaseIntake & { borrower: Borrower; case: Case };

export type BorrowerRepository = {
  listConversations(borrowerId: string): Promise<Conversation[]>;
  findConversation(conversationId: string): Promise<Conversation | null>;
  saveConversation(
    conversationId: string,
    borrowerId: string,
    data: SaveConversationInput,
  ): Promise<Conversation>;
  deleteConversation(conversationId: string): Promise<void>;
  createCaseForConversation(
    borrowerId: string,
    data: CreateBorrowerCaseData,
  ): Promise<NewCaseResult>;
  findOwnIntake(caseId: string, borrowerId: string): Promise<OwnIntakeRow | null>;
  updateIntake(caseId: string, data: SaveIntakeData): Promise<OwnIntakeRow>;
};

// Prisma needs Prisma.DbNull to store a database NULL in a Json column.
function toJsonField(value: Prisma.InputJsonValue | null) {
  if (value === null) return Prisma.DbNull;
  return value;
}

export class PrismaBorrowerRepository implements BorrowerRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  listConversations(borrowerId: string) {
    return this.prisma.conversation.findMany({
      where: { borrowerId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  findConversation(conversationId: string) {
    return this.prisma.conversation.findUnique({ where: { conversationId } });
  }

  saveConversation(conversationId: string, borrowerId: string, data: SaveConversationInput) {
    const lead = toJsonField(data.lead);
    return this.prisma.conversation.upsert({
      where: { conversationId },
      create: { conversationId, borrowerId, title: data.title, messages: data.messages, lead },
      update: { title: data.title, messages: data.messages, lead },
    });
  }

  async deleteConversation(conversationId: string) {
    await this.prisma.conversation.delete({ where: { conversationId } });
  }

  // One transaction: the case, the link on the conversation and an empty intake.
  createCaseForConversation(borrowerId: string, data: CreateBorrowerCaseData) {
    return this.prisma.$transaction(async (tx) => {
      const conversation = await tx.conversation.findUnique({
        where: { conversationId: data.conversationId },
      });
      if (conversation && conversation.caseId) {
        return { caseId: conversation.caseId, created: false };
      }

      if (!conversation) {
        await tx.conversation.create({
          data: { conversationId: data.conversationId, borrowerId, title: 'New chat' },
        });
      }

      const newCase = await tx.case.create({
        data: {
          caseName: data.caseName,
          noOfApplicant: 1,
          status: 'NEW',
          borrowerId,
          transactionType: data.transactionType,
          dealType: data.dealType,
        },
      });
      await tx.conversation.update({
        where: { conversationId: data.conversationId },
        data: { caseId: newCase.caseId },
      });
      await tx.caseIntake.create({ data: { caseId: newCase.caseId, borrowerId } });
      return { caseId: newCase.caseId, created: true };
    });
  }

  findOwnIntake(caseId: string, borrowerId: string) {
    return this.prisma.caseIntake.findFirst({
      where: { caseId, borrowerId },
      include: { borrower: true, case: true },
    });
  }

  updateIntake(caseId: string, data: SaveIntakeData) {
    // The two list fields are Json columns, so they are fixed up here.
    const { mortgages, otherProperties, ...rest } = data;
    const update: Prisma.CaseIntakeUpdateInput = { ...rest };
    if (mortgages !== undefined) update.mortgages = toJsonField(mortgages);
    if (otherProperties !== undefined) update.otherProperties = toJsonField(otherProperties);
    return this.prisma.caseIntake.update({
      where: { caseId },
      data: update,
      include: { borrower: true, case: true },
    });
  }
}
