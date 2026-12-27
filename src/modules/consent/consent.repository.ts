import type {
  ConsentCode,
  ConsentDelivery,
  ConsentRecord,
  PrismaClient,
  SignatureMethod,
} from '../../generated/prisma/client';
import type { ConsentForm } from './consent-form';
import { codeRequired } from './consent.errors';

// The account the borrower is signed in to, as it is when they sign.
export type Signer = {
  firstName: string;
  lastName: string;
  email: string;
  notificationEmail: string | null;
  phone: string;
};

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
  emailCodeId: string;
  emailCodeSentTo: string;
  emailCodeSentAt: Date;
  emailCodeMessageId: string;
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

export type NewConsentCode = Omit<ConsentCode, 'attempts' | 'usedAt'>;

export type NewConsentDelivery = Omit<ConsentDelivery, 'createdAt'>;

// Services depend on this type, so tests can pass an in-memory fake.
export type ConsentRepository = {
  findSigner(borrowerId: string): Promise<Signer | null>;
  createCode(code: NewConsentCode): Promise<void>;
  // The newest code sent for this borrower and case, used or not.
  latestCode(borrowerId: string, caseId: string): Promise<ConsentCode | null>;
  countCodesSince(borrowerId: string, caseId: string, since: Date): Promise<number>;
  addCodeAttempt(codeId: string): Promise<void>;
  // The record and its document, saved together or not at all, and the code it was signed with
  // marked used. A code that is already used saves nothing (code_required).
  createSigned(record: NewConsentRecord, document: SignedDocument): Promise<void>;
  createDelivery(delivery: NewConsentDelivery): Promise<ConsentDelivery>;
  // Oldest first.
  listDeliveries(consentIds: string[]): Promise<ConsentDelivery[]>;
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
    return {
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      notificationEmail: row.notificationEmail,
      phone: row.phone,
    };
  }

  async createCode(code: NewConsentCode) {
    await this.prisma.consentCode.create({ data: code });
  }

  latestCode(borrowerId: string, caseId: string) {
    return this.prisma.consentCode.findFirst({
      where: { borrowerId, caseId },
      orderBy: [{ sentAt: 'desc' }, { codeId: 'desc' }],
    });
  }

  countCodesSince(borrowerId: string, caseId: string, since: Date) {
    return this.prisma.consentCode.count({ where: { borrowerId, caseId, sentAt: { gte: since } } });
  }

  async addCodeAttempt(codeId: string) {
    await this.prisma.consentCode.update({
      where: { codeId },
      data: { attempts: { increment: 1 } },
    });
  }

  async createSigned(record: NewConsentRecord, document: SignedDocument) {
    await this.prisma.$transaction(async (tx) => {
      // Only one signature per code, even when two arrive at once.
      const used = await tx.consentCode.updateMany({
        where: { codeId: record.emailCodeId, usedAt: null },
        data: { usedAt: record.signedAt },
      });
      if (used.count !== 1) throw codeRequired();
      await tx.document.create({
        data: {
          ...document,
          type: 'CONSENT',
          mimeType: 'application/pdf',
          uploadedBy: 'BORROWER',
          status: 'UPLOADED',
        },
      });
      await tx.consentRecord.create({ data: record });
    });
  }

  createDelivery(delivery: NewConsentDelivery) {
    return this.prisma.consentDelivery.create({ data: delivery });
  }

  listDeliveries(consentIds: string[]) {
    if (consentIds.length === 0) return Promise.resolve([]);
    return this.prisma.consentDelivery.findMany({
      where: { consentId: { in: consentIds } },
      orderBy: [{ createdAt: 'asc' }, { deliveryId: 'asc' }],
    });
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
