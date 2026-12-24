import type { ConsentRecord, Document } from '../../generated/prisma/client';
import type { Logger } from '../../logger';
import type { DocumentStorage } from '../../storage/document-storage';
import { notApproved, storageUnavailable } from '../documents/documents.errors';
import type { DocumentRepository } from '../documents/documents.repository';
import { caseNotFound } from '../extract/extract.errors';
import { CURRENT_FORM, formSha256, requiredStatementIds, sha256 } from './consent-form';
import { buildConsentPdf } from './consent-pdf';
import {
  type ConsentChecks,
  type ConsentEvidence,
  checkRecord,
  evidenceSha256,
  makeSeal,
} from './consent-record';
import { nameMatches, readSignature, validTimeZone } from './consent-signature';
import {
  consentAlreadySigned,
  consentNotSigned,
  formOutdated,
  nameMismatch,
  statementsNotAccepted,
} from './consent.errors';
import type { ConsentRepository } from './consent.repository';
import type { SignConsentData } from './consent.schemas';

// What the borrower app passes on about the browser that signed.
export type SigningClient = { ipAddress: string | null; userAgent: string | null };

const CURRENT_FORM_SHA256 = formSha256(CURRENT_FORM);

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
  };
}

// What the borrower sees of their own signature.
function toSigned(record: ConsentRecord) {
  return {
    consentId: record.consentId,
    formVersion: record.formVersion,
    signerName: record.signerName,
    signatureMethod: record.signatureMethod,
    signedAt: record.signedAt,
    timeZone: record.timeZone,
    recordSha256: record.recordSha256,
  };
}

function pdfFilename(record: ConsentRecord) {
  return `Signed consent ${record.signedAt.toISOString().slice(0, 10)}.pdf`;
}

export class ConsentService {
  private documents: DocumentRepository;
  private consents: ConsentRepository;
  private storage: DocumentStorage | null;
  private sealKey: Buffer;
  private logger: Logger;

  constructor(
    documents: DocumentRepository,
    consents: ConsentRepository,
    storage: DocumentStorage | null,
    sealKey: Buffer,
    logger: Logger,
  ) {
    this.documents = documents;
    this.consents = consents;
    this.storage = storage;
    this.sealKey = sealKey;
    this.logger = logger;
  }

  // The form to sign, and the signature already made when there is one.
  async getForBorrower(borrowerId: string, caseId: string) {
    const info = await this.requireBorrowerCase(borrowerId, caseId);
    const signer = await this.consents.findSigner(borrowerId);
    if (!signer) throw caseNotFound();
    const current = await this.currentConsent(caseId);

    return {
      caseId,
      caseName: info.caseName,
      form: { ...CURRENT_FORM, sha256: CURRENT_FORM_SHA256 },
      accountName: `${signer.firstName} ${signer.lastName}`,
      signed: current?.record ? toSigned(current.record) : null,
      // A consent uploaded as a file before the page could be signed: it still counts.
      uploaded: current && !current.record ? toCaseDocument(current.document) : null,
    };
  }

  async sign(borrowerId: string, caseId: string, data: SignConsentData, client: SigningClient) {
    const info = await this.requireBorrowerCase(borrowerId, caseId);
    const storage = this.requireStorage();
    if (await this.currentConsent(caseId)) throw consentAlreadySigned();

    if (data.formVersion !== CURRENT_FORM.version || data.formSha256 !== CURRENT_FORM_SHA256) {
      throw formOutdated();
    }
    const required = requiredStatementIds(CURRENT_FORM);
    const accepted = new Set(data.accepted);
    if (!required.every((id) => accepted.has(id))) throw statementsNotAccepted();

    const signer = await this.consents.findSigner(borrowerId);
    if (!signer) throw caseNotFound();
    const accountName = `${signer.firstName} ${signer.lastName}`;
    if (!nameMatches(data.signerName, signer.firstName, signer.lastName)) {
      throw nameMismatch(accountName);
    }
    const signaturePng = await readSignature(data.signature);

    const consentId = Bun.randomUUIDv7();
    const documentId = Bun.randomUUIDv7();
    // Server time, to the millisecond the database keeps.
    const signedAt = new Date();
    const evidence: ConsentEvidence = {
      consentId,
      caseId,
      caseName: info.caseName,
      borrowerId,
      formVersion: CURRENT_FORM.version,
      formSha256: CURRENT_FORM_SHA256,
      acceptedStatements: required,
      signerName: data.signerName,
      accountName,
      accountEmail: signer.email,
      accountPhone: signer.phone,
      signatureMethod: data.signatureMethod,
      signatureSha256: sha256(signaturePng),
      signedAt: signedAt.toISOString(),
      ipAddress: client.ipAddress,
      userAgent: client.userAgent,
      timeZone: validTimeZone(data.timeZone),
    };
    const recordSha256 = evidenceSha256(evidence);
    const pdf = await buildConsentPdf({ form: CURRENT_FORM, evidence, recordSha256, signaturePng });
    const pdfSha256 = sha256(pdf);

    // Two copies: the case's document, which goes if the case or document is deleted, and the
    // record's own, which stays with the record.
    const pdfObjectId = `consents/${consentId}.pdf`;
    const caseObjectId = `cases/${caseId}/${documentId}.pdf`;
    await storage.write(pdfObjectId, pdf, 'application/pdf');
    await storage.write(caseObjectId, pdf, 'application/pdf');

    const record = {
      ...evidence,
      signedAt,
      documentId,
      formText: CURRENT_FORM,
      signaturePng: new Uint8Array(signaturePng),
      recordSha256,
      pdfObjectId,
      pdfSha256,
      seal: makeSeal(this.sealKey, recordSha256, pdfSha256),
    };
    const filename = `Signed consent ${evidence.signedAt.slice(0, 10)}.pdf`;
    try {
      await this.consents.createSigned(record, {
        documentId,
        caseId,
        objectId: caseObjectId,
        filename,
        sizeBytes: pdf.length,
        uploadedAt: signedAt,
      });
    } catch (error) {
      // Nothing was saved, so the files would only be orphans.
      await storage.delete(caseObjectId).catch(() => undefined);
      await storage.delete(pdfObjectId).catch(() => undefined);
      throw error;
    }

    const message = `${accountName} signed the consent form.`;
    await this.documents.createNotification(caseId, 'CONSENT_UPLOADED', message);
    this.logger.info({ caseId, consentId }, 'consent signed');

    return {
      consentId,
      formVersion: evidence.formVersion,
      signerName: evidence.signerName,
      signatureMethod: evidence.signatureMethod,
      signedAt,
      timeZone: evidence.timeZone,
      recordSha256,
    };
  }

  // A short-lived link to the borrower's copy of their signed consent.
  async pdfUrlForBorrower(borrowerId: string, caseId: string) {
    await this.requireBorrowerCase(borrowerId, caseId);
    const storage = this.requireStorage();
    const current = await this.currentConsent(caseId);
    if (!current?.record) throw consentNotSigned();
    return {
      url: storage.createPreviewUrl(current.record.pdfObjectId, pdfFilename(current.record)),
    };
  }

  // Every signature on the case, with the full signing record, each one checked again now.
  async listForBroker(caseId: string) {
    const info = await this.documents.findCaseInfo(caseId);
    const records = await this.consents.listForCase(caseId);
    if (!info && records.length === 0) throw caseNotFound();

    const result = [];
    for (const record of records) {
      const checks: ConsentChecks = {
        ...checkRecord(record, this.sealKey),
        pdf: await this.checkPdf(record),
      };
      result.push({
        consentId: record.consentId,
        documentId: record.documentId,
        caseName: record.caseName,
        formVersion: record.formVersion,
        formSha256: record.formSha256,
        acceptedStatements: record.acceptedStatements,
        signerName: record.signerName,
        accountName: record.accountName,
        accountEmail: record.accountEmail,
        accountPhone: record.accountPhone,
        signatureMethod: record.signatureMethod,
        signatureSha256: record.signatureSha256,
        signedAt: record.signedAt,
        ipAddress: record.ipAddress,
        userAgent: record.userAgent,
        timeZone: record.timeZone,
        recordSha256: record.recordSha256,
        pdfSha256: record.pdfSha256,
        verified: Object.values(checks).every((check) => check === true),
        checks,
      });
    }
    return { caseId, records: result };
  }

  private async checkPdf(record: ConsentRecord) {
    if (!this.storage) return null;
    try {
      const bytes = await this.storage.read(record.pdfObjectId);
      return sha256(bytes) === record.pdfSha256;
    } catch (error) {
      this.logger.warn({ err: error, consentId: record.consentId }, 'could not read a consent PDF');
      return null;
    }
  }

  // The newest consent document, and the signature it was made from (null for an uploaded file).
  private async currentConsent(caseId: string) {
    const uploaded = await this.documents.listUploaded(caseId);
    let document: Document | null = null;
    for (const row of uploaded) {
      if (row.type === 'CONSENT') document = row;
    }
    if (!document) return null;
    const record = await this.consents.findByDocument(document.documentId);
    return { document, record };
  }

  private requireStorage() {
    if (!this.storage) throw storageUnavailable();
    return this.storage;
  }

  // The same checks, in the same order, as the borrower's document routes.
  private async requireBorrowerCase(borrowerId: string, caseId: string) {
    const info = await this.documents.findCaseInfo(caseId);
    if (!info || info.borrowerId !== borrowerId) throw caseNotFound();
    if (info.decision !== 'APPROVED') throw notApproved();
    return info;
  }
}
