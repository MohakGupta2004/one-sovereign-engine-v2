import type {
  ConsentCode,
  ConsentDelivery,
  ConsentRecord,
} from '../../src/generated/prisma/client';
import { codeRequired } from '../../src/modules/consent/consent.errors';
import type {
  ConsentRepository,
  NewConsentCode,
  NewConsentDelivery,
  NewConsentRecord,
  SignedDocument,
  Signer,
} from '../../src/modules/consent/consent.repository';
import type { InMemoryDocumentRepository } from './in-memory-document-repository';

// Documents go to the document fake, so the document routes see the signed consent.
export class InMemoryConsentRepository implements ConsentRepository {
  private documents: InMemoryDocumentRepository;
  private records: ConsentRecord[] = [];
  private codes: ConsentCode[] = [];
  private deliveries: ConsentDelivery[] = [];
  private signers = new Map<string, Signer>();

  constructor(documents: InMemoryDocumentRepository) {
    this.documents = documents;
  }

  // Test setup: the account a borrower id belongs to. Unset ids are John Smith.
  setSigner(borrowerId: string, signer: Signer) {
    this.signers.set(borrowerId, signer);
  }

  // Test setup: changes a saved record, as someone editing the database would.
  tamper(consentId: string, changes: Partial<ConsentRecord>) {
    const row = this.records.find((record) => record.consentId === consentId);
    if (!row) throw new Error(`no consent ${consentId}`);
    Object.assign(row, changes);
  }

  // Test setup: moves every code's times back, as if they were sent that long ago.
  ageCodes(milliseconds: number) {
    for (const code of this.codes) {
      code.sentAt = new Date(code.sentAt.getTime() - milliseconds);
      code.expiresAt = new Date(code.expiresAt.getTime() - milliseconds);
    }
  }

  async findSigner(borrowerId: string) {
    const signer = this.signers.get(borrowerId);
    if (signer) return signer;
    return {
      firstName: 'John',
      lastName: 'Smith',
      email: 'john@example.com',
      notificationEmail: null,
      phone: '+16045550100',
    };
  }

  async createCode(code: NewConsentCode) {
    this.codes.push({ ...code, attempts: 0, usedAt: null });
  }

  async latestCode(borrowerId: string, caseId: string) {
    const rows = this.codes.filter(
      (code) => code.borrowerId === borrowerId && code.caseId === caseId,
    );
    rows.sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
    return rows[0] ? { ...rows[0] } : null;
  }

  async countCodesSince(borrowerId: string, caseId: string, since: Date) {
    return this.codes.filter(
      (code) => code.borrowerId === borrowerId && code.caseId === caseId && code.sentAt >= since,
    ).length;
  }

  async addCodeAttempt(codeId: string) {
    const code = this.codes.find((row) => row.codeId === codeId);
    if (code) code.attempts += 1;
  }

  async createSigned(record: NewConsentRecord, document: SignedDocument) {
    const code = this.codes.find((row) => row.codeId === record.emailCodeId);
    if (!code || code.usedAt) throw codeRequired();
    code.usedAt = record.signedAt;
    await this.documents.createDocument({
      documentId: document.documentId,
      caseId: document.caseId,
      type: 'CONSENT',
      objectId: document.objectId,
      filename: document.filename,
      mimeType: 'application/pdf',
      sizeBytes: document.sizeBytes,
      uploadedBy: 'BORROWER',
    });
    await this.documents.markUploaded(document.documentId, document.sizeBytes, 'application/pdf');
    this.records.push({ ...record, formText: record.formText, createdAt: new Date() });
  }

  async createDelivery(delivery: NewConsentDelivery) {
    const row = { ...delivery, createdAt: new Date() };
    this.deliveries.push(row);
    return { ...row };
  }

  async listDeliveries(consentIds: string[]) {
    return this.deliveries
      .filter((row) => consentIds.includes(row.consentId))
      .map((row) => ({ ...row }));
  }

  async findByDocument(documentId: string) {
    const row = this.records.find((record) => record.documentId === documentId);
    return row ? { ...row } : null;
  }

  async listForCase(caseId: string) {
    const rows = this.records.filter((record) => record.caseId === caseId);
    rows.sort((a, b) => b.signedAt.getTime() - a.signedAt.getTime());
    return rows.map((row) => ({ ...row }));
  }
}
