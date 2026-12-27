import type {
  CaseIntake,
  Document,
  DocumentType,
  IntakeDecision,
  Notification,
  NotificationKind,
  PipelineStep,
  PrismaClient,
  TransactionType,
  UploadedBy,
} from '../../generated/prisma/client';
import { notificationEmailOf } from '../borrower/notification-email';
import type { CustomRequest, CustomRequestInput, RequestItem } from './document-types';
import { unknownCustomRequest } from './documents.errors';

// A case with what the document rules need to know about its borrower.
export type CaseInfo = {
  caseId: string;
  caseName: string;
  transactionType: TransactionType;
  isConstruction: boolean;
  borrowerId: string | null;
  // email is the login email; our emails go to notificationEmail.
  borrower: {
    firstName: string;
    lastName: string;
    email: string;
    notificationEmail: string;
  } | null;
  decision: IntakeDecision | null;
};

export type NewDocument = {
  documentId: string;
  caseId: string;
  type: DocumentType;
  objectId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: UploadedBy;
  customRequestId?: string;
};

// caseName is null, like caseId, when the notification is not about a case.
export type NotificationRow = Notification & { caseName: string | null };

// Services depend on this type, so tests can pass an in-memory fake.
export type DocumentRepository = {
  findCaseInfo(caseId: string): Promise<CaseInfo | null>;
  // What the borrower told the chatbot. Null for a case the broker made.
  findIntake(caseId: string): Promise<CaseIntake | null>;

  createDocument(data: NewDocument): Promise<void>;
  findDocument(caseId: string, documentId: string): Promise<Document | null>;
  // Completed uploads only, oldest first.
  listUploaded(caseId: string): Promise<Document[]>;
  listObjectIds(caseId: string): Promise<string[]>;
  // True only for the call that changed the document from PENDING to UPLOADED.
  markUploaded(documentId: string, sizeBytes: number, mimeType: string): Promise<boolean>;
  // Also takes the document out of its custom field.
  updateType(documentId: string, type: DocumentType): Promise<Document>;
  deleteDocument(documentId: string): Promise<void>;

  listRequests(caseId: string): Promise<RequestItem[]>;
  // Oldest first.
  listCustomRequests(caseId: string): Promise<CustomRequest[]>;
  // customRequests left out = the custom fields stay as they are.
  replaceRequests(
    caseId: string,
    requests: RequestItem[],
    customRequests?: CustomRequestInput[],
  ): Promise<void>;

  listSteps(caseId: string): Promise<PipelineStep[]>;
  saveStep(step: PipelineStep): Promise<void>;
  deleteSteps(caseId: string, types: DocumentType[]): Promise<void>;
  failRunningSteps(error: string, errorCode: string): Promise<void>;

  createNotification(caseId: string, kind: NotificationKind, message: string): Promise<void>;
  listNotifications(limit: number): Promise<NotificationRow[]>;
  countUnreadNotifications(): Promise<number>;
  markNotificationsRead(): Promise<void>;
};

export class PrismaDocumentRepository implements DocumentRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async findCaseInfo(caseId: string) {
    const row = await this.prisma.case.findUnique({
      where: { caseId },
      include: { borrower: true, intake: true },
    });
    if (!row) return null;

    let borrower = null;
    if (row.borrower) {
      const { firstName, lastName, email } = row.borrower;
      const notificationEmail = notificationEmailOf(row.borrower);
      borrower = { firstName, lastName, email, notificationEmail };
    }
    let decision = null;
    if (row.intake) decision = row.intake.decision;

    return {
      caseId: row.caseId,
      caseName: row.caseName,
      transactionType: row.transactionType,
      isConstruction: row.isConstruction,
      borrowerId: row.borrowerId,
      borrower,
      decision,
    };
  }

  findIntake(caseId: string) {
    return this.prisma.caseIntake.findUnique({ where: { caseId } });
  }

  async createDocument(data: NewDocument) {
    await this.prisma.document.create({ data });
  }

  findDocument(caseId: string, documentId: string) {
    return this.prisma.document.findFirst({ where: { caseId, documentId } });
  }

  listUploaded(caseId: string) {
    return this.prisma.document.findMany({
      where: { caseId, status: 'UPLOADED' },
      orderBy: [{ uploadedAt: 'asc' }, { documentId: 'asc' }],
    });
  }

  async listObjectIds(caseId: string) {
    const rows = await this.prisma.document.findMany({ where: { caseId } });
    return rows.map((row) => row.objectId);
  }

  async markUploaded(documentId: string, sizeBytes: number, mimeType: string) {
    const result = await this.prisma.document.updateMany({
      where: { documentId, status: 'PENDING' },
      data: { status: 'UPLOADED', uploadedAt: new Date(), sizeBytes, mimeType },
    });
    return result.count === 1;
  }

  updateType(documentId: string, type: DocumentType) {
    const data = { type, customRequestId: null };
    return this.prisma.document.update({ where: { documentId }, data });
  }

  async deleteDocument(documentId: string) {
    await this.prisma.document.deleteMany({ where: { documentId } });
  }

  async listRequests(caseId: string) {
    const rows = await this.prisma.documentRequest.findMany({
      where: { caseId },
      orderBy: { type: 'asc' },
    });
    return rows.map((row) => ({ type: row.type, required: row.required }));
  }

  async listCustomRequests(caseId: string) {
    const rows = await this.prisma.customDocumentRequest.findMany({
      where: { caseId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({ id: row.id, label: row.label, required: row.required }));
  }

  async replaceRequests(
    caseId: string,
    requests: RequestItem[],
    customRequests?: CustomRequestInput[],
  ) {
    const rows = requests.map((request) => ({ caseId, ...request }));
    await this.prisma.$transaction(async (tx) => {
      await tx.documentRequest.deleteMany({ where: { caseId } });
      await tx.documentRequest.createMany({ data: rows });
      if (!customRequests) return;

      // Kept fields are updated, not recreated: their files are linked to the id.
      const keptIds: string[] = [];
      for (const field of customRequests) {
        if (field.id) keptIds.push(field.id);
      }
      await tx.customDocumentRequest.deleteMany({ where: { caseId, id: { notIn: keptIds } } });

      for (const field of customRequests) {
        const data = { label: field.label, required: field.required };
        if (field.id) {
          const where = { id: field.id, caseId };
          const updated = await tx.customDocumentRequest.updateMany({ where, data });
          // Deleted by another save since it was checked. Throwing undoes this save.
          if (updated.count !== 1) throw unknownCustomRequest();
        } else {
          // Made here, in list order, so that fields saved together keep that order.
          const id = Bun.randomUUIDv7();
          await tx.customDocumentRequest.create({ data: { ...data, id, caseId } });
        }
      }
    });
  }

  listSteps(caseId: string) {
    return this.prisma.pipelineStep.findMany({ where: { caseId } });
  }

  async saveStep(step: PipelineStep) {
    await this.prisma.pipelineStep.upsert({
      where: { caseId_type: { caseId: step.caseId, type: step.type } },
      create: step,
      update: step,
    });
  }

  async deleteSteps(caseId: string, types: DocumentType[]) {
    await this.prisma.pipelineStep.deleteMany({ where: { caseId, type: { in: types } } });
  }

  async failRunningSteps(error: string, errorCode: string) {
    await this.prisma.pipelineStep.updateMany({
      where: { status: 'RUNNING' },
      data: { status: 'FAILED', error, errorCode, finishedAt: new Date() },
    });
  }

  async createNotification(caseId: string, kind: NotificationKind, message: string) {
    await this.prisma.notification.create({ data: { caseId, kind, message } });
  }

  async listNotifications(limit: number) {
    const rows = await this.prisma.notification.findMany({
      include: { case: true },
      orderBy: [{ createdAt: 'desc' }, { notificationId: 'desc' }],
      take: limit,
    });

    const result: NotificationRow[] = [];
    for (const row of rows) {
      const { case: caseRow, ...notification } = row;
      let caseName = null;
      if (caseRow) caseName = caseRow.caseName;
      result.push({ ...notification, caseName });
    }
    return result;
  }

  countUnreadNotifications() {
    return this.prisma.notification.count({ where: { readAt: null } });
  }

  async markNotificationsRead() {
    await this.prisma.notification.updateMany({
      where: { readAt: null },
      data: { readAt: new Date() },
    });
  }
}
