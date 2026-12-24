import type { ConsentRecord, PrismaClient, SignatureMethod } from '../../generated/prisma/client';
import type { ConsentForm } from './consent-form';

// The account the borrower is signed in to, as it is when they sign.
export type Signer = { firstName: string; lastName: string; email: string; phone: string };

export type NewConsentRecord = {
  consentId: string;
  caseId: string;
  borrowerId: string;
  documentId: string;
  caseName: string;
  formVersion: string;
  formText: ConsentForm;
  formSha256: string;
  acceptedStatements: string[];
  signerName: string;
  accountName: string;
  accountEmail: string;
  accountPhone: string;
  signatureMethod: SignatureMethod;
  signaturePng: Uint8Array<ArrayBuffer>;
  signatureSha256: string;
  signedAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  timeZone: string | null;
  recordSha256: string;
  pdfObjectId: string;
  pdfSha256: string;
  seal: string;
};

// The case's CONSENT document made from the record: already uploaded when it is saved.
export type SignedDocument = {
  documentId: string;
  caseId: string;
  objectId: string;
  filename: string;
  sizeBytes: number;
  uploadedAt: Date;
};

// Services depend on this type, so tests can pass an in-memory fake.
export type ConsentRepository = {
  findSigner(borrowerId: string): Promise<Signer | null>;
  // The record and its document, saved together or not at all.
  createSigned(record: NewConsentRecord, document: SignedDocument): Promise<void>;
  findByDocument(documentId: string): Promise<ConsentRecord | null>;
  // Newest first. Includes records whose document was deleted since.
  listForCase(caseId: string): Promise<ConsentRecord[]>;
};

export class PrismaConsentRepository implements ConsentRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async findSigner(borrowerId: string) {
    const row = await this.prisma.borrower.findUnique({ where: { borrowerId } });
    if (!row) return null;
    return { firstName: row.firstName, lastName: row.lastName, email: row.email, phone: row.phone };
  }

  async createSigned(record: NewConsentRecord, document: SignedDocument) {
    await this.prisma.$transaction([
      this.prisma.document.create({
        data: {
          ...document,
          type: 'CONSENT',
          mimeType: 'application/pdf',
          uploadedBy: 'BORROWER',
          status: 'UPLOADED',
        },
      }),
      this.prisma.consentRecord.create({ data: record }),
    ]);
  }

  findByDocument(documentId: string) {
    return this.prisma.consentRecord.findUnique({ where: { documentId } });
  }

  listForCase(caseId: string) {
    return this.prisma.consentRecord.findMany({
      where: { caseId },
      orderBy: [{ signedAt: 'desc' }, { consentId: 'desc' }],
    });
  }
}
