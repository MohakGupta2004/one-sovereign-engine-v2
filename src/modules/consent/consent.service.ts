import { createHmac, hkdfSync, randomInt, timingSafeEqual } from 'node:crypto';

import type {
  ConsentCode,
  ConsentDelivery,
  ConsentRecord,
  Document,
} from '../../generated/prisma/client';
import type { Logger } from '../../logger';
import { emailUnavailable } from '../../mail/mail.errors';
import type { Mailer } from '../../mail/mailer';
import type { DocumentStorage } from '../../storage/document-storage';
import { notificationEmailOf } from '../borrower/notification-email';
import { BORROWER_DOCUMENT_LABELS } from '../documents/document-types';
import { currentRequests } from '../documents/document.service';
import { notApproved, storageUnavailable } from '../documents/documents.errors';
import type { CaseInfo, DocumentRepository } from '../documents/documents.repository';
import { caseNotFound } from '../extract/extract.errors';
import { documentsLink } from '../intake/consent-email';
import { buildCodeEmail, buildDocumentsEmail, buildSignedCopyEmail } from './consent-emails';
import { CURRENT_FORM, formSha256, requiredStatementIds, sha256 } from './consent-form';
import { buildConsentPdf, formatSignedAt } from './consent-pdf';
import {
  type ConsentChecks,
  type ConsentEvidence,
  checkRecord,
  evidenceSha256,
  makeSeal,
} from './consent-record';
import { nameMatches, readSignature, validTimeZone } from './consent-signature';
import {
  codeExpired,
  codeLocked,
  codeRequired,
  codeTooSoon,
  codeWrong,
  consentAlreadySigned,
  consentNotSigned,
  formOutdated,
  nameMismatch,
  statementsNotAccepted,
  tooManyCodes,
} from './consent.errors';
import type { ConsentRepository } from './consent.repository';
import type { SignConsentData } from './consent.schemas';

// What the borrower app passes on about the browser that signed.
export type SigningClient = { ipAddress: string | null; userAgent: string | null };

const CURRENT_FORM_SHA256 = formSha256(CURRENT_FORM);

// The emailed code: how long it works, how soon another can be sent, and the limits that keep
// a six-digit code from being guessed.
const CODE_MINUTES = 10;
const RESEND_AFTER_MS = 60_000;
const MAX_CODES_PER_HOUR = 5;
const MAX_CODE_ATTEMPTS = 5;
const MAX_ERROR_LENGTH = 300;

function sameHex(a: string, b: string) {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

// A code that can still be entered: not used, not expired, not locked by wrong tries.
function liveCode(code: ConsentCode | null, now: Date) {
  if (!code || code.usedAt || code.expiresAt <= now || code.attempts >= MAX_CODE_ATTEMPTS) {
    return null;
  }
  return code;
}

function toCodeState(code: ConsentCode) {
  return {
    sentTo: code.sentTo,
    sentAt: code.sentAt,
    expiresAt: code.expiresAt,
    resendAt: new Date(code.sentAt.getTime() + RESEND_AFTER_MS),
  };
}

// The emails of the signed copy: where, when, and Resend's id, or why it was not sent.
function toDelivery(row: ConsentDelivery) {
  return { sentTo: row.sentTo, sentAt: row.createdAt, messageId: row.messageId, error: row.error };
}

function lastSentCopy(rows: ConsentDelivery[]) {
  const sent = rows.filter((row) => row.messageId);
  const last = sent.at(-1);
  return last ? { sentTo: last.sentTo, sentAt: last.createdAt } : null;
}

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

// What the borrower sees of their own signature.
function toSigned(record: ConsentRecord, copy: { sentTo: string; sentAt: Date } | null) {
  return {
    consentId: record.consentId,
    formVersion: record.formVersion,
    signerName: record.signerName,
    signatureMethod: record.signatureMethod,
    signedAt: record.signedAt,
    timeZone: record.timeZone,
    recordSha256: record.recordSha256,
    copy,
  };
}

function pdfFilename(record: ConsentRecord) {
  return `Signed consent ${record.signedAt.toISOString().slice(0, 10)}.pdf`;
}

export class ConsentService {
  private documents: DocumentRepository;
  private consents: ConsentRepository;
  private storage: DocumentStorage | null;
  private mailer: Mailer | null;
  private sealKey: Buffer;
  private codeKey: Buffer;
  private logger: Logger;
  private borrowerAppUrl: string;

  // mailer is null when email is not set up: codes cannot be sent then, so nobody can sign.
  constructor(
    documents: DocumentRepository,
    consents: ConsentRepository,
    storage: DocumentStorage | null,
    mailer: Mailer | null,
    sealKey: Buffer,
    logger: Logger,
    borrowerAppUrl: string,
  ) {
    this.documents = documents;
    this.consents = consents;
    this.storage = storage;
    this.mailer = mailer;
    this.sealKey = sealKey;
    // Codes are kept as an HMAC with a key of their own, so a copy of the table gives none away.
    this.codeKey = Buffer.from(hkdfSync('sha256', sealKey, 'onesovereign', 'consent-code', 32));
    this.logger = logger;
    this.borrowerAppUrl = borrowerAppUrl;
  }

  // The form to sign, and the signature already made when there is one.
  async getForBorrower(borrowerId: string, caseId: string) {
    const info = await this.requireBorrowerCase(borrowerId, caseId);
    const signer = await this.consents.findSigner(borrowerId);
    if (!signer) throw caseNotFound();
    const current = await this.currentConsent(caseId);
    const copies = current?.record
      ? await this.consents.listDeliveries([current.record.consentId])
      : [];
    const code = current
      ? null
      : liveCode(await this.consents.latestCode(borrowerId, caseId), new Date());
    const codeEmail = notificationEmailOf(signer);

    return {
      caseId,
      caseName: info.caseName,
      form: { ...CURRENT_FORM, sha256: CURRENT_FORM_SHA256 },
      accountName: `${signer.firstName} ${signer.lastName}`,
      accountEmail: signer.email,
      codeEmail,
      // A code already emailed and still good, so a reload does not ask for another.
      code: code && code.sentTo === codeEmail ? toCodeState(code) : null,
      signed: current?.record ? toSigned(current.record, lastSentCopy(copies)) : null,
      // A consent uploaded as a file before the page could be signed: it still counts.
      uploaded: current && !current.record ? toCaseDocument(current.document) : null,
    };
  }

  // Emails a six-digit code to the borrower's notification address. Entering it to sign shows the
  // signer could read that inbox at the time, not only that they knew the password.
  async sendCode(borrowerId: string, caseId: string) {
    await this.requireBorrowerCase(borrowerId, caseId);
    if (await this.currentConsent(caseId)) throw consentAlreadySigned();
    if (!this.mailer) throw emailUnavailable();
    const signer = await this.consents.findSigner(borrowerId);
    if (!signer) throw caseNotFound();

    const to = notificationEmailOf(signer);
    const now = new Date();
    const latest = await this.consents.latestCode(borrowerId, caseId);
    const wait = latest ? latest.sentAt.getTime() + RESEND_AFTER_MS - now.getTime() : 0;
    if (wait > 0) throw codeTooSoon(Math.ceil(wait / 1000));
    const hourAgo = new Date(now.getTime() - 60 * 60_000);
    if ((await this.consents.countCodesSince(borrowerId, caseId, hourAgo)) >= MAX_CODES_PER_HOUR) {
      throw tooManyCodes();
    }

    const codeId = Bun.randomUUIDv7();
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const sent = await this.mailer.send(
      buildCodeEmail({
        to,
        firstName: signer.firstName,
        code,
        minutes: CODE_MINUTES,
      }),
    );
    const row = {
      codeId,
      caseId,
      borrowerId,
      sentTo: to,
      codeHash: this.hashCode(codeId, code),
      messageId: sent.id,
      sentAt: now,
      expiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000),
    };
    await this.consents.createCode(row);
    this.logger.info({ caseId, codeId }, 'consent code sent');
    return toCodeState({ ...row, attempts: 0, usedAt: null });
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
    const notificationEmail = notificationEmailOf(signer);
    const code = await this.checkCode(borrowerId, caseId, data.code, notificationEmail);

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
      emailCheck: {
        codeId: code.codeId,
        sentTo: code.sentTo,
        sentAt: code.sentAt.toISOString(),
        messageId: code.messageId,
      },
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

    // The record keeps the email check in columns of its own.
    const facts = { ...evidence };
    delete facts.emailCheck;
    const record = {
      ...facts,
      emailCodeId: code.codeId,
      emailCodeSentTo: code.sentTo,
      emailCodeSentAt: code.sentAt,
      emailCodeMessageId: code.messageId,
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

    // The signature stands whether or not the copy goes out; the borrower can download it.
    const copy = await this.emailCopy({
      to: notificationEmail,
      firstName: signer.firstName,
      evidence,
      recordSha256,
      pdf,
      filename,
    });
    await this.emailDocumentsList({
      to: notificationEmail,
      firstName: signer.firstName,
      accountEmail: signer.email,
      info,
    });

    return {
      consentId,
      formVersion: evidence.formVersion,
      signerName: evidence.signerName,
      signatureMethod: evidence.signatureMethod,
      signedAt,
      timeZone: evidence.timeZone,
      recordSha256,
      copy,
    };
  }

  private hashCode(codeId: string, code: string) {
    return createHmac('sha256', this.codeKey).update(`${codeId}:${code}`).digest('hex');
  }

  // The newest code for this case must be live, sent to the current notification address, and match.
  private async checkCode(borrowerId: string, caseId: string, entered: string, email: string) {
    const latest = await this.consents.latestCode(borrowerId, caseId);
    if (!latest || latest.usedAt || latest.sentTo !== email) throw codeRequired();
    if (latest.expiresAt <= new Date()) throw codeExpired();
    if (latest.attempts >= MAX_CODE_ATTEMPTS) throw codeLocked();
    if (!sameHex(this.hashCode(latest.codeId, entered), latest.codeHash)) {
      await this.consents.addCodeAttempt(latest.codeId);
      const left = MAX_CODE_ATTEMPTS - latest.attempts - 1;
      throw left > 0 ? codeWrong(left) : codeLocked();
    }
    return latest;
  }

  // Emails the signed PDF to the borrower and keeps a row of it either way.
  private async emailCopy(input: {
    to: string;
    firstName: string;
    evidence: ConsentEvidence;
    recordSha256: string;
    pdf: Uint8Array;
    filename: string;
  }) {
    const { evidence } = input;
    const deliveryId = Bun.randomUUIDv7();
    let messageId: string | null = null;
    let error: string | null = null;
    try {
      if (!this.mailer) throw emailUnavailable();
      const sent = await this.mailer.send(
        buildSignedCopyEmail({
          to: input.to,
          firstName: input.firstName,
          caseName: evidence.caseName,
          signerName: evidence.signerName,
          signedAtLocal: formatSignedAt(evidence.signedAt, evidence.timeZone).local,
          consentId: evidence.consentId,
          recordSha256: input.recordSha256,
          pdf: input.pdf,
          filename: input.filename,
        }),
      );
      messageId = sent.id;
    } catch (failure) {
      error = (failure instanceof Error ? failure.message : String(failure)).slice(
        0,
        MAX_ERROR_LENGTH,
      );
      this.logger.error(
        { err: failure, consentId: evidence.consentId },
        'could not email the signed consent',
      );
    }
    try {
      const row = await this.consents.createDelivery({
        deliveryId,
        consentId: evidence.consentId,
        sentTo: input.to,
        messageId,
        error,
      });
      return row.messageId ? { sentTo: row.sentTo, sentAt: row.createdAt } : null;
    } catch (failure) {
      this.logger.error(
        { err: failure, consentId: evidence.consentId },
        'could not save a consent delivery',
      );
      return messageId ? { sentTo: input.to, sentAt: new Date() } : null;
    }
  }

  // Emails what to upload next. The signature already stands, so a failure is only logged.
  private async emailDocumentsList(input: {
    to: string;
    firstName: string;
    accountEmail: string;
    info: CaseInfo;
  }) {
    const { info } = input;
    try {
      if (!this.mailer) throw emailUnavailable();
      // The list the documents page asks for, required ones first as the page shows them.
      const saved = await this.documents.listRequests(info.caseId);
      const requests = currentRequests(info, saved);
      const items = [];
      for (const request of requests) {
        items.push({ label: BORROWER_DOCUMENT_LABELS[request.type], required: request.required });
      }
      const customRequests = await this.documents.listCustomRequests(info.caseId);
      for (const field of customRequests) {
        items.push({ label: field.label, required: field.required });
      }
      const required = items.filter((item) => item.required);
      const optional = items.filter((item) => !item.required);
      await this.mailer.send(
        buildDocumentsEmail({
          to: input.to,
          firstName: input.firstName,
          caseName: info.caseName,
          documents: [...required, ...optional],
          documentsLink: documentsLink(this.borrowerAppUrl, info.caseId),
          accountEmail: input.accountEmail,
        }),
      );
    } catch (failure) {
      this.logger.error(
        { err: failure, caseId: info.caseId },
        'could not email the list of documents',
      );
    }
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
    const deliveries = await this.consents.listDeliveries(
      records.map((record) => record.consentId),
    );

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
        emailCheck: record.emailCodeId
          ? {
              sentTo: record.emailCodeSentTo,
              sentAt: record.emailCodeSentAt,
              messageId: record.emailCodeMessageId,
            }
          : null,
        copies: deliveries.filter((row) => row.consentId === record.consentId).map(toDelivery),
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
