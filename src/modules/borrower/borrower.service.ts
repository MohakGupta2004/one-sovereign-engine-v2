import type { Conversation, Prisma } from '../../generated/prisma/client';
import { caseNotFound } from '../extract/extract.errors';
import { toIntakeResponse } from '../intake/intake.service';
import { conversationNotFound, intakeLocked } from './borrower.errors';
import type { BorrowerRepository } from './borrower.repository';
import type {
  CreateBorrowerCaseData,
  SaveConversationData,
  SaveIntakeData,
} from './borrower.schemas';

function toSummary(row: Conversation) {
  return {
    conversationId: row.conversationId,
    title: row.title,
    caseId: row.caseId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class BorrowerService {
  private repository: BorrowerRepository;

  constructor(repository: BorrowerRepository) {
    this.repository = repository;
  }

  async listConversations(borrowerId: string) {
    const rows = await this.repository.listConversations(borrowerId);
    const result = [];
    for (const row of rows) {
      result.push(toSummary(row));
    }
    return result;
  }

  async getConversation(borrowerId: string, conversationId: string) {
    const row = await this.findOwnConversation(borrowerId, conversationId);
    if (!row) throw conversationNotFound();
    return { ...toSummary(row), messages: row.messages, lead: row.lead };
  }

  async saveConversation(borrowerId: string, conversationId: string, data: SaveConversationData) {
    const existing = await this.repository.findConversation(conversationId);
    if (existing && existing.borrowerId !== borrowerId) throw conversationNotFound();

    const row = await this.repository.saveConversation(conversationId, borrowerId, {
      title: data.title,
      messages: data.messages as Prisma.InputJsonValue,
      lead: data.lead as Prisma.InputJsonValue | null,
    });
    return toSummary(row);
  }

  async deleteConversation(borrowerId: string, conversationId: string) {
    const row = await this.findOwnConversation(borrowerId, conversationId);
    if (!row) throw conversationNotFound();
    await this.repository.deleteConversation(conversationId);
  }

  async createCase(borrowerId: string, data: CreateBorrowerCaseData) {
    const existing = await this.repository.findConversation(data.conversationId);
    if (existing && existing.borrowerId !== borrowerId) throw conversationNotFound();
    return this.repository.createCaseForConversation(borrowerId, data);
  }

  async saveIntake(borrowerId: string, caseId: string, data: SaveIntakeData) {
    const intake = await this.repository.findOwnIntake(caseId, borrowerId);
    if (!intake) throw caseNotFound();
    if (intake.decision !== 'PENDING') throw intakeLocked();
    const updated = await this.repository.updateIntake(caseId, data);
    return toIntakeResponse(updated);
  }

  private async findOwnConversation(borrowerId: string, conversationId: string) {
    const row = await this.repository.findConversation(conversationId);
    if (!row || row.borrowerId !== borrowerId) return null;
    return row;
  }
}
