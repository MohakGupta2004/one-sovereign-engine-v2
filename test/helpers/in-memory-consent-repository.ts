import type { ConsentRecord } from '../../src/generated/prisma/client';
import type {
  ConsentRepository,
  NewConsentRecord,
  SignedDocument,
  Signer,
} from '../../src/modules/consent/consent.repository';
import type { InMemoryDocumentRepository } from './in-memory-document-repository';

// Documents go to the document fake, so the document routes see the signed consent.
export class InMemoryConsentRepository implements ConsentRepository {
  private documents: InMemoryDocumentRepository;
  private records: ConsentRecord[] = [];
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

  async findSigner(borrowerId: string) {
    const signer = this.signers.get(borrowerId);
    if (signer) return signer;
    return {
      firstName: 'John',
      lastName: 'Smith',
      email: 'john@example.com',
      phone: '+16045550100',
    };
  }

  async createSigned(record: NewConsentRecord, document: SignedDocument) {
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
