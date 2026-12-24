import {
  type Borrower,
  type Case,
  type CaseIntake,
  type Conversation,
  Prisma,
  type PrismaClient,
} from '../../generated/prisma/client';
import type { CreateIntakeData, SaveIntakeData } from './borrower.schemas';

export type SaveConversationInput = {
  title: string;
  messages: Prisma.InputJsonValue;
  lead: Prisma.InputJsonValue | null;
};

export type NewIntakeResult = {
  intakeId: string;
  created: boolean;
};

export type OwnIntakeRow = CaseIntake & { borrower: Borrower; case: Case | null };

export type BorrowerRepository = {
  listConversations(borrowerId: string): Promise<Conversation[]>;
  findConversation(conversationId: string): Promise<Conversation | null>;
  saveConversation(
    conversationId: string,
    borrowerId: string,
    data: SaveConversationInput,
  ): Promise<Conversation>;
  deleteConversation(conversationId: string): Promise<void>;
  createIntakeForConversation(borrowerId: string, data: CreateIntakeData): Promise<NewIntakeResult>;
  findOwnIntake(intakeId: string, borrowerId: string): Promise<OwnIntakeRow | null>;
  updateIntake(intakeId: string, data: SaveIntakeData): Promise<OwnIntakeRow>;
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

  // One transaction: the conversation (if new) and an empty request for it. No case is made here:
  // that only happens when a broker approves the request.
  createIntakeForConversation(borrowerId: string, data: CreateIntakeData) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.caseIntake.findUnique({
        where: { conversationId: data.conversationId },
      });
      if (existing) return { intakeId: existing.intakeId, created: false };

      const conversation = await tx.conversation.findUnique({
        where: { conversationId: data.conversationId },
      });
      if (!conversation) {
        await tx.conversation.create({
          data: { conversationId: data.conversationId, borrowerId, title: 'New chat' },
        });
      }

      const intake = await tx.caseIntake.create({
        data: { borrowerId, conversationId: data.conversationId, caseName: data.caseName },
      });
      return { intakeId: intake.intakeId, created: true };
    });
  }

  findOwnIntake(intakeId: string, borrowerId: string) {
    return this.prisma.caseIntake.findFirst({
      where: { intakeId, borrowerId },
      include: { borrower: true, case: true },
    });
  }

  updateIntake(intakeId: string, data: SaveIntakeData) {
    // The two list fields are Json columns, so they are fixed up here.
    const { mortgages, otherProperties, ...rest } = data;
    const update: Prisma.CaseIntakeUpdateInput = { ...rest };
    if (mortgages !== undefined) update.mortgages = toJsonField(mortgages);
    if (otherProperties !== undefined) update.otherProperties = toJsonField(otherProperties);
    return this.prisma.caseIntake.update({
      where: { intakeId },
      data: update,
      include: { borrower: true, case: true },
    });
  }
}
