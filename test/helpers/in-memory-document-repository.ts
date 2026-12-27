import type {
  CaseIntake,
  Document,
  DocumentType,
  IntakeDecision,
  NotificationKind,
  PipelineStep,
} from '../../src/generated/prisma/client';
import type {
  CustomRequest,
  CustomRequestInput,
  RequestItem,
} from '../../src/modules/documents/document-types';
import type {
  DocumentRepository,
  NewDocument,
  NotificationRow,
} from '../../src/modules/documents/documents.repository';
import type { InMemoryExtractRepository } from './in-memory-extract-repository';

// Cases come from the extract fake, so both see the same ones.
export class InMemoryDocumentRepository implements DocumentRepository {
  private cases: InMemoryExtractRepository;
  private decisions = new Map<string, IntakeDecision>();
  private intakes = new Map<string, CaseIntake>();
  private documents: Document[] = [];
  private requests = new Map<string, RequestItem[]>();
  private customRequests = new Map<string, CustomRequest[]>();
  private steps: PipelineStep[] = [];
  private notifications: NotificationRow[] = [];

  constructor(cases: InMemoryExtractRepository) {
    this.cases = cases;
  }

  // Test setup: the broker's answer to the intake of a case.
  setDecision(caseId: string, decision: IntakeDecision) {
    this.decisions.set(caseId, decision);
  }

  // Test setup: the chat answers behind a case.
  setIntake(caseId: string, intake: CaseIntake) {
    this.intakes.set(caseId, intake);
  }

  async findIntake(caseId: string) {
    return this.intakes.get(caseId) ?? null;
  }

  async findCaseInfo(caseId: string) {
    const row = await this.cases.findCase(caseId);
    if (!row) return null;

    let borrower = null;
    if (row.borrowerId) {
      borrower = {
        firstName: 'John',
        lastName: 'Smith',
        email: 'john@example.com',
        notificationEmail: 'john@example.com',
      };
    }
    return {
      caseId,
      caseName: row.caseName,
      transactionType: row.transactionType,
      isConstruction: row.isConstruction,
      borrowerId: row.borrowerId,
      borrower,
      decision: this.decisions.get(caseId) ?? null,
    };
  }

  async createDocument(data: NewDocument) {
    this.documents.push({
      ...data,
      customRequestId: data.customRequestId ?? null,
      status: 'PENDING',
      createdAt: new Date(),
      uploadedAt: null,
    });
  }

  // Copies are returned, like a database: a row read earlier does not change later.
  async findDocument(caseId: string, documentId: string) {
    for (const row of this.documents) {
      if (row.caseId === caseId && row.documentId === documentId) return { ...row };
    }
    return null;
  }

  async listUploaded(caseId: string) {
    const rows = this.documents.filter((row) => row.caseId === caseId && row.status === 'UPLOADED');
    rows.sort((a, b) => {
      const difference = a.uploadedAt!.getTime() - b.uploadedAt!.getTime();
      if (difference !== 0) return difference;
      return a.documentId.localeCompare(b.documentId);
    });
    return rows.map((row) => ({ ...row }));
  }

  async listObjectIds(caseId: string) {
    return this.documents.filter((row) => row.caseId === caseId).map((row) => row.objectId);
  }

  async markUploaded(documentId: string, sizeBytes: number, mimeType: string) {
    const row = this.documents.find((item) => item.documentId === documentId);
    if (!row || row.status !== 'PENDING') return false;
    row.status = 'UPLOADED';
    row.uploadedAt = new Date();
    row.sizeBytes = sizeBytes;
    row.mimeType = mimeType;
    return true;
  }

  async updateType(documentId: string, type: DocumentType) {
    const row = this.documents.find((item) => item.documentId === documentId);
    if (!row) throw new Error(`no document ${documentId}`);
    row.type = type;
    row.customRequestId = null;
    return { ...row };
  }

  async deleteDocument(documentId: string) {
    this.documents = this.documents.filter((row) => row.documentId !== documentId);
  }

  async listRequests(caseId: string) {
    return this.requests.get(caseId) ?? [];
  }

  async listCustomRequests(caseId: string) {
    const fields = this.customRequests.get(caseId) ?? [];
    return fields.map((field) => ({ ...field }));
  }

  async replaceRequests(
    caseId: string,
    requests: RequestItem[],
    customRequests?: CustomRequestInput[],
  ) {
    this.requests.set(caseId, [...requests]);
    if (!customRequests) return;

    const before = this.customRequests.get(caseId) ?? [];
    const after: CustomRequest[] = [];
    // Kept fields stay in their old places, new ones go last: oldest first.
    for (const field of before) {
      const kept = customRequests.find((item) => item.id === field.id);
      if (kept) {
        after.push({ id: field.id, label: kept.label, required: kept.required });
        continue;
      }
      // What the database does when a field is deleted.
      for (const document of this.documents) {
        if (document.customRequestId === field.id) document.customRequestId = null;
      }
    }
    for (const field of customRequests) {
      if (field.id) continue;
      after.push({ id: Bun.randomUUIDv7(), label: field.label, required: field.required });
    }
    this.customRequests.set(caseId, after);
  }

  async listSteps(caseId: string) {
    return this.steps.filter((row) => row.caseId === caseId).map((row) => ({ ...row }));
  }

  async saveStep(step: PipelineStep) {
    this.steps = this.steps.filter((row) => row.caseId !== step.caseId || row.type !== step.type);
    this.steps.push({ ...step });
  }

  async deleteSteps(caseId: string, types: DocumentType[]) {
    this.steps = this.steps.filter((row) => row.caseId !== caseId || !types.includes(row.type));
  }

  async failRunningSteps(error: string, errorCode: string) {
    for (const row of this.steps) {
      if (row.status !== 'RUNNING') continue;
      row.status = 'FAILED';
      row.error = error;
      row.errorCode = errorCode;
      row.finishedAt = new Date();
    }
  }

  // A null case is for notifications about no case, which the email change fake adds here.
  async createNotification(caseId: string | null, kind: NotificationKind, message: string) {
    const row = caseId ? await this.cases.findCase(caseId) : null;
    this.notifications.push({
      notificationId: Bun.randomUUIDv7(),
      caseId,
      caseName: row?.caseName ?? null,
      kind,
      message,
      readAt: null,
      createdAt: new Date(),
    });
  }

  async listNotifications(limit: number) {
    return [...this.notifications].reverse().slice(0, limit);
  }

  async countUnreadNotifications() {
    return this.notifications.filter((row) => row.readAt === null).length;
  }

  async markNotificationsRead() {
    for (const row of this.notifications) row.readAt = new Date();
  }
}
