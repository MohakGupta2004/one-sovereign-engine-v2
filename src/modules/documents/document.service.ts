import type { Document, UploadedBy } from '../../generated/prisma/client';
import type { Logger } from '../../logger';
import type { DocumentStorage } from '../../storage/document-storage';
import { caseNotFound } from '../extract/extract.errors';
import { unsupportedFile } from '../extract/extractors/base.extractor';
import { getTemplate } from '../summary/template';
import {
  type CustomRequest,
  type CustomRequestInput,
  DOCUMENT_LABELS,
  type RequestItem,
  defaultRequests,
} from './document-types';
import {
  consentLocked,
  consentRequired,
  documentNotFound,
  fileTooLarge,
  notApproved,
  pipelineRunning,
  storageUnavailable,
  tooManyDocuments,
  typeNotRequested,
  unknownCustomRequest,
  uploadMissing,
} from './documents.errors';
import type { CaseInfo, DocumentRepository } from './documents.repository';
import type { CreateDocumentData } from './documents.schemas';
import type { PipelineService } from './pipeline.service';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_DOCUMENTS_PER_FIELD = 20;

const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

function toCaseDocument(row: Document) {
  return {
    documentId: row.documentId,
    caseId: row.caseId,
    type: row.type,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    uploadedBy: row.uploadedBy,
    uploadedAt: row.uploadedAt,
    customRequestId: row.customRequestId,
  };
}

// The documents come oldest first, so the last consent is the newest.
function newestConsent(documents: Document[]) {
  let consent = null;
  for (const document of documents) {
    if (document.type === 'CONSENT') consent = toCaseDocument(document);
  }
  return consent;
}

function defaultRequestsFor(info: CaseInfo) {
  return defaultRequests(getTemplate(info.transactionType, info.isConstruction));
}

// The broker's saved list without the documents the loan type no longer uses, or the default list.
// Other documents are always asked for.
export function currentRequests(info: CaseInfo, saved: RequestItem[]): RequestItem[] {
  const defaults = defaultRequestsFor(info);
  const usable = saved.filter((request) => isRequested(defaults, request.type));
  if (usable.length === 0) return defaults;
  if (!isRequested(usable, 'OTHER')) usable.push({ type: 'OTHER', required: false });
  return usable;
}

function isRequested(requests: RequestItem[], type: string) {
  return requests.some((request) => request.type === type);
}

// A custom field's files are type OTHER, so both the type and the field have to match.
function isInField(document: Document, type: Document['type'], customRequestId: string | null) {
  return document.type === type && document.customRequestId === customRequestId;
}

function hasAllRequired(
  requests: RequestItem[],
  customRequests: CustomRequest[],
  documents: Document[],
) {
  for (const request of requests) {
    if (!request.required) continue;
    if (!documents.some((document) => isInField(document, request.type, null))) return false;
  }
  for (const field of customRequests) {
    if (!field.required) continue;
    if (!documents.some((document) => isInField(document, 'OTHER', field.id))) return false;
  }
  return true;
}

export class DocumentService {
  private repository: DocumentRepository;
  private storage: DocumentStorage | null;
  private pipelineService: PipelineService;
  private logger: Logger;
  // Deletes of stored files still going on after their request was answered.
  private cleanups = new Set<Promise<void>>();

  constructor(
    repository: DocumentRepository,
    storage: DocumentStorage | null,
    pipelineService: PipelineService,
    logger: Logger,
  ) {
    this.repository = repository;
    this.storage = storage;
    this.pipelineService = pipelineService;
    this.logger = logger;
  }

  async listForBorrower(borrowerId: string, caseId: string) {
    const info = await this.requireBorrowerCase(borrowerId, caseId);
    const uploaded = await this.repository.listUploaded(caseId);
    const consent = newestConsent(uploaded);

    let requests: RequestItem[] = [];
    let customRequests: CustomRequest[] = [];
    if (consent) {
      requests = await this.getRequests(info);
      customRequests = await this.repository.listCustomRequests(caseId);
    }

    const documents = [];
    for (const document of uploaded) {
      if (document.type === 'CONSENT' || !isRequested(requests, document.type)) continue;
      documents.push(toCaseDocument(document));
    }

    return {
      caseId,
      caseName: info.caseName,
      consentUploaded: consent !== null,
      consent,
      requests,
      customRequests,
      documents,
    };
  }

  async listForBroker(caseId: string) {
    const info = await this.requireCase(caseId);
    // Read before the data: when this says "finished", the steps below are final.
    const running = this.pipelineService.isRunning(caseId);
    const uploaded = await this.repository.listUploaded(caseId);
    const saved = await this.repository.listRequests(caseId);
    const customRequests = await this.repository.listCustomRequests(caseId);
    const steps = await this.pipelineService.getSteps(info, uploaded);

    return {
      caseId,
      borrower: info.borrower,
      decision: info.decision,
      consent: newestConsent(uploaded),
      requests: currentRequests(info, saved),
      requestsSaved: saved.length > 0,
      customRequests,
      documents: uploaded.map(toCaseDocument),
      steps,
      running,
    };
  }

  async saveRequests(
    caseId: string,
    requests: RequestItem[],
    customRequests?: CustomRequestInput[],
  ) {
    await this.requireCase(caseId);
    const existing = await this.repository.listCustomRequests(caseId);
    for (const field of customRequests ?? []) {
      if (field.id && !existing.some((item) => item.id === field.id)) throw unknownCustomRequest();
    }
    await this.repository.replaceRequests(caseId, requests, customRequests);
    return this.repository.listRequests(caseId);
  }

  async createForBorrower(borrowerId: string, caseId: string, data: CreateDocumentData) {
    const info = await this.requireBorrowerCase(borrowerId, caseId);
    if (data.type !== 'CONSENT') {
      await this.checkBorrowerMayUpload(info, data.type, data.customRequestId ?? null);
    }
    return this.createUpload(caseId, 'BORROWER', data);
  }

  async createForBroker(caseId: string, data: CreateDocumentData) {
    await this.requireCase(caseId);
    if (data.type === 'CONSENT') throw consentLocked();
    if (data.customRequestId && !(await this.isCaseField(caseId, data.customRequestId))) {
      throw unknownCustomRequest();
    }
    return this.createUpload(caseId, 'BROKER', data);
  }

  async completeForBorrower(borrowerId: string, caseId: string, documentId: string) {
    const info = await this.requireBorrowerCase(borrowerId, caseId);
    const document = await this.repository.findDocument(caseId, documentId);
    if (!document || document.uploadedBy !== 'BORROWER') throw documentNotFound();
    if (document.status === 'UPLOADED') return toCaseDocument(document);
    if (document.type !== 'CONSENT') {
      await this.checkBorrowerMayUpload(info, document.type, document.customRequestId);
    }

    const { row, firstTime } = await this.finishUpload(document);
    if (firstTime) await this.notifyUpload(info, row);
    return toCaseDocument(row);
  }

  async completeForBroker(caseId: string, documentId: string) {
    await this.requireCase(caseId);
    const document = await this.repository.findDocument(caseId, documentId);
    if (!document) throw documentNotFound();
    if (document.status === 'UPLOADED') return toCaseDocument(document);
    if (document.type === 'CONSENT') throw consentLocked();

    const { row } = await this.finishUpload(document);
    return toCaseDocument(row);
  }

  async move(caseId: string, documentId: string, type: Document['type']) {
    const document = await this.requireUploaded(caseId, documentId);
    if (document.type === 'CONSENT' || type === 'CONSENT') throw consentLocked();
    this.checkNotRunning(caseId);

    const row = await this.repository.updateType(documentId, type);
    return toCaseDocument(row);
  }

  async remove(caseId: string, documentId: string) {
    const document = await this.requireUploaded(caseId, documentId);
    this.checkNotRunning(caseId);
    const storage = this.requireStorage();

    // The object goes first: if that fails, the row stays and the delete can be tried again.
    await storage.delete(document.objectId);
    await this.repository.deleteDocument(documentId);
  }

  async preview(caseId: string, documentId: string) {
    const document = await this.requireUploaded(caseId, documentId);
    const storage = this.requireStorage();
    const url = storage.createPreviewUrl(document.objectId, document.filename);
    return { url, mimeType: document.mimeType, filename: document.filename };
  }

  checkNotRunning(caseId: string) {
    if (this.pipelineService.isRunning(caseId)) throw pipelineRunning();
  }

  // Includes uploads that never completed, so deleting a case leaves nothing behind.
  listObjectIds(caseId: string) {
    return this.repository.listObjectIds(caseId);
  }

  // Used after a case is deleted. Returns at once, so the request does not wait for storage.
  deleteObjectsInBackground(objectIds: string[]) {
    const cleanup = this.deleteObjects(objectIds);
    this.cleanups.add(cleanup);
    void cleanup.then(() => this.cleanups.delete(cleanup));
  }

  async waitForCleanups() {
    await Promise.all(this.cleanups);
  }

  // A failure is only logged: the case is already gone.
  private async deleteObjects(objectIds: string[]) {
    if (!this.storage) return;
    for (const objectId of objectIds) {
      try {
        await this.storage.delete(objectId);
      } catch (error) {
        this.logger.error({ err: error, objectId }, 'could not delete a stored document');
      }
    }
  }

  private requireStorage() {
    if (!this.storage) throw storageUnavailable();
    return this.storage;
  }

  private async requireCase(caseId: string) {
    const info = await this.repository.findCaseInfo(caseId);
    if (!info) throw caseNotFound();
    return info;
  }

  // The guard of every borrower endpoint. The order of the checks is part of the API.
  private async requireBorrowerCase(borrowerId: string, caseId: string) {
    const info = await this.repository.findCaseInfo(caseId);
    if (!info || info.borrowerId !== borrowerId) throw caseNotFound();
    if (info.decision !== 'APPROVED') throw notApproved();
    return info;
  }

  private async isCaseField(caseId: string, customRequestId: string) {
    const fields = await this.repository.listCustomRequests(caseId);
    return fields.some((field) => field.id === customRequestId);
  }

  private async checkBorrowerMayUpload(
    info: CaseInfo,
    type: Document['type'],
    customRequestId: string | null,
  ) {
    const uploaded = await this.repository.listUploaded(info.caseId);
    if (!newestConsent(uploaded)) throw consentRequired();

    const requests = await this.getRequests(info);
    if (!isRequested(requests, type)) throw typeNotRequested();
    if (customRequestId && !(await this.isCaseField(info.caseId, customRequestId))) {
      throw typeNotRequested();
    }
  }

  private async getRequests(info: CaseInfo): Promise<RequestItem[]> {
    const saved = await this.repository.listRequests(info.caseId);
    return currentRequests(info, saved);
  }

  private async requireUploaded(caseId: string, documentId: string) {
    await this.requireCase(caseId);
    const document = await this.repository.findDocument(caseId, documentId);
    if (!document || document.status !== 'UPLOADED') throw documentNotFound();
    return document;
  }

  // `exceptId`: the document being completed, which a repeated call may already have saved.
  private async isFieldFull(
    caseId: string,
    type: Document['type'],
    customRequestId: string | null,
    exceptId?: string,
  ) {
    const uploaded = await this.repository.listUploaded(caseId);
    const others = uploaded.filter(
      (document) => isInField(document, type, customRequestId) && document.documentId !== exceptId,
    );
    return others.length >= MAX_DOCUMENTS_PER_FIELD;
  }

  private async createUpload(caseId: string, uploadedBy: UploadedBy, data: CreateDocumentData) {
    const storage = this.requireStorage();
    const extension = EXTENSIONS[data.mimeType];
    if (!extension) throw unsupportedFile(data.filename);
    if (data.sizeBytes > MAX_FILE_BYTES) throw fileTooLarge();
    const customRequestId = data.customRequestId ?? null;
    if (await this.isFieldFull(caseId, data.type, customRequestId)) throw tooManyDocuments();

    const documentId = Bun.randomUUIDv7();
    const objectId = `cases/${caseId}/${documentId}.${extension}`;
    await this.repository.createDocument({ ...data, documentId, caseId, objectId, uploadedBy });

    const uploadUrl = storage.createUploadUrl(objectId, data.mimeType);
    return { documentId, uploadUrl };
  }

  // The upload URL enforces neither type nor size, so the stored object is checked here.
  private async finishUpload(document: Document) {
    const storage = this.requireStorage();
    const object = await storage.stat(document.objectId);
    if (!object) throw uploadMissing();

    let problem = null;
    if (!EXTENSIONS[object.mimeType] || object.sizeBytes === 0) {
      problem = unsupportedFile(document.filename);
    } else if (object.sizeBytes > MAX_FILE_BYTES) {
      problem = fileTooLarge();
    } else if (
      await this.isFieldFull(
        document.caseId,
        document.type,
        document.customRequestId,
        document.documentId,
      )
    ) {
      // Many uploads can be started before any of them completes.
      problem = tooManyDocuments();
    }
    if (problem) {
      await storage.delete(document.objectId);
      await this.repository.deleteDocument(document.documentId);
      throw problem;
    }

    const firstTime = await this.repository.markUploaded(
      document.documentId,
      object.sizeBytes,
      object.mimeType,
    );
    const row = await this.repository.findDocument(document.caseId, document.documentId);
    if (!row) throw documentNotFound();
    return { row, firstTime };
  }

  private async notifyUpload(info: CaseInfo, document: Document) {
    const borrower = info.borrower;
    if (!borrower) return;
    const name = `${borrower.firstName} ${borrower.lastName}`;

    if (document.type === 'CONSENT') {
      // A consent uploaded as a file sends no email: only signing on the page does (ConsentService).
      const message = `${name} signed the consent form.`;
      await this.repository.createNotification(info.caseId, 'CONSENT_UPLOADED', message);
      return;
    }

    const customRequests = await this.repository.listCustomRequests(info.caseId);
    const field = customRequests.find((item) => item.id === document.customRequestId);
    let label = DOCUMENT_LABELS[document.type];
    if (field) label = field.label;
    const message = `${name} uploaded ${document.filename} (${label}).`;
    await this.repository.createNotification(info.caseId, 'DOCUMENT_UPLOADED', message);

    // Compare with the documents up to this one, so that uploads finishing at the same
    // time still give exactly one "all in" notification.
    const uploaded = await this.repository.listUploaded(info.caseId);
    const index = uploaded.findIndex((row) => row.documentId === document.documentId);
    const requests = await this.getRequests(info);
    const before = uploaded.slice(0, index);
    const upToNow = uploaded.slice(0, index + 1);
    const completeBefore = hasAllRequired(requests, customRequests, before);
    const completeNow = hasAllRequired(requests, customRequests, upToNow);
    if (!completeBefore && completeNow) {
      const ready = `All required documents are in for ${info.caseName}. Add the credit bureau and the appraisal next.`;
      await this.repository.createNotification(info.caseId, 'REQUIRED_DOCUMENTS_READY', ready);
    }
  }
}
