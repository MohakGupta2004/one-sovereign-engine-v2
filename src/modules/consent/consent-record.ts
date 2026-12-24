import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

import type { Config } from '../../config';
import type { ConsentRecord, SignatureMethod } from '../../generated/prisma/client';
import { type ConsentForm, canonicalJson, formSha256, sha256 } from './consent-form';

/*
 * How a signed consent proves itself later:
 *  - formSha256: the text the borrower was shown, so changing a word of it shows.
 *  - signatureSha256: the signature image as received.
 *  - recordSha256: every fact of the signing below (form fingerprint, ticks, names, signature
 *    fingerprint, time, IP, device), printed on the PDF the borrower keeps.
 *  - pdfSha256: the signed PDF as stored.
 *  - seal: HMAC-SHA256 of the record and PDF fingerprints with a key only the server holds. Anyone
 *    can recompute a SHA-256 after editing a row; no one can make a matching seal without the key.
 */

// The emailed code entered to sign: where it went, when, and Resend's id for the email.
export type EmailCheck = { codeId: string; sentTo: string; sentAt: string; messageId: string };

// The facts that recordSha256 covers. Missing values are null, never undefined, so the hash of a
// record read back from the database is the same as when it was made. The one exception is
// emailCheck: records signed before codes were asked for leave it out, so their fingerprints
// stay as they were.
export type ConsentEvidence = {
  consentId: string;
  caseId: string;
  caseName: string;
  borrowerId: string;
  formVersion: string;
  formSha256: string;
  acceptedStatements: string[];
  signerName: string;
  accountName: string;
  accountEmail: string;
  accountPhone: string;
  signatureMethod: SignatureMethod;
  signatureSha256: string;
  signedAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  timeZone: string | null;
  emailCheck?: EmailCheck;
};

export function evidenceSha256(evidence: ConsentEvidence) {
  return sha256(canonicalJson(evidence));
}

// The seal key: CONSENT_SEAL_KEY when it is set (do set it in production, and never change it),
// otherwise one derived from JWT_SECRET so that development works without another setting.
export function consentSealKey(config: Config) {
  if (config.CONSENT_SEAL_KEY) return Buffer.from(config.CONSENT_SEAL_KEY, 'utf8');
  return Buffer.from(hkdfSync('sha256', config.JWT_SECRET, 'onesovereign', 'consent-seal', 32));
}

export function makeSeal(key: Buffer, recordSha256: string, pdfSha256: string) {
  return createHmac('sha256', key).update(`${recordSha256}:${pdfSha256}`).digest('hex');
}

function sameHex(a: string, b: string) {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

// A stored record's facts, in the shape its recordSha256 was made from.
export function evidenceOf(record: ConsentRecord): ConsentEvidence {
  return {
    consentId: record.consentId,
    caseId: record.caseId,
    caseName: record.caseName,
    borrowerId: record.borrowerId,
    formVersion: record.formVersion,
    formSha256: record.formSha256,
    acceptedStatements: record.acceptedStatements,
    signerName: record.signerName,
    accountName: record.accountName,
    accountEmail: record.accountEmail,
    accountPhone: record.accountPhone,
    signatureMethod: record.signatureMethod,
    signatureSha256: record.signatureSha256,
    signedAt: record.signedAt.toISOString(),
    ipAddress: record.ipAddress,
    userAgent: record.userAgent,
    timeZone: record.timeZone,
    ...(record.emailCodeId &&
    record.emailCodeSentTo &&
    record.emailCodeSentAt &&
    record.emailCodeMessageId
      ? {
          emailCheck: {
            codeId: record.emailCodeId,
            sentTo: record.emailCodeSentTo,
            sentAt: record.emailCodeSentAt.toISOString(),
            messageId: record.emailCodeMessageId,
          },
        }
      : {}),
  };
}

export type ConsentChecks = {
  // The stored form text still has the fingerprint it was signed with.
  form: boolean;
  // The stored signature image still has its fingerprint.
  signature: boolean;
  // The stored facts still give the record fingerprint printed on the PDF.
  record: boolean;
  // The archived PDF is there and unchanged. Null when storage could not be reached.
  pdf: boolean | null;
  // The seal was made by this server for these fingerprints.
  seal: boolean;
};

// Everything except the PDF, which the caller reads from storage.
export function checkRecord(record: ConsentRecord, key: Buffer): Omit<ConsentChecks, 'pdf'> {
  return {
    form: sameHex(formSha256(record.formText as ConsentForm), record.formSha256),
    signature: sameHex(sha256(record.signaturePng), record.signatureSha256),
    record: sameHex(evidenceSha256(evidenceOf(record)), record.recordSha256),
    seal: sameHex(makeSeal(key, record.recordSha256, record.pdfSha256), record.seal),
  };
}
