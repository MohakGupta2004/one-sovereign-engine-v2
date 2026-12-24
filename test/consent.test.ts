import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';

import type { Mailer, OutgoingEmail } from '../src/mail/mailer';
import { CURRENT_FORM, requiredStatementIds, sha256 } from '../src/modules/consent/consent-form';
import { evidenceOf, evidenceSha256 } from '../src/modules/consent/consent-record';
import { nameMatches } from '../src/modules/consent/consent-signature';
import {
  InMemoryConsentRepository,
  InMemoryDocumentRepository,
  InMemoryDocumentStorage,
  InMemoryExtractRepository,
  borrowerAuth,
  brokerAuth,
  createTestApp,
} from './helpers/test-app';

// A signature as the page sends it: a transparent PNG with a stroke across it.
function signaturePng(options: { blank?: boolean } = {}) {
  const canvas = createCanvas(600, 180);
  const context = canvas.getContext('2d');
  if (!options.blank) {
    context.strokeStyle = '#111';
    context.lineWidth = 5;
    context.beginPath();
    context.moveTo(40, 120);
    context.bezierCurveTo(140, 20, 220, 170, 320, 80);
    context.bezierCurveTo(400, 20, 480, 150, 560, 90);
    context.stroke();
  }
  return 'data:image/png;base64,' + canvas.toBuffer('image/png').toString('base64');
}

// Keeps every email it is given. failWhen makes chosen sends fail, as Resend can.
class FakeMailer implements Mailer {
  sent: OutgoingEmail[] = [];
  failWhen: ((email: OutgoingEmail) => boolean) | null = null;

  async send(email: OutgoingEmail) {
    if (this.failWhen?.(email)) throw new Error('Resend is down');
    this.sent.push(email);
    return { id: `email-${this.sent.length}` };
  }
}

const MINUTE = 60_000;

async function setup(options: { approved?: boolean; email?: boolean } = {}) {
  const extract = new InMemoryExtractRepository();
  const documents = new InMemoryDocumentRepository(extract);
  const consent = new InMemoryConsentRepository(documents);
  const storage = new InMemoryDocumentStorage();
  const mailer = new FakeMailer();
  const app = createTestApp({
    extract,
    documents,
    consent,
    storage,
    mailer: options.email === false ? undefined : mailer,
  });

  const caseRow = await extract.createCase({ caseName: 'Smith purchase', noOfApplicant: 1 });
  const caseId = caseRow.caseId;
  await extract.setBorrower(caseId, 'test-borrower');
  if (options.approved !== false) documents.setDecision(caseId, 'APPROVED');
  return { app, documents, consent, storage, mailer, caseId };
}

type Context = Awaited<ReturnType<typeof setup>>;

function consentPath(context: Context) {
  return `/api/v1/borrower/cases/${context.caseId}/consent`;
}

function getConsent(context: Context, borrowerId = 'test-borrower') {
  return request(context.app)
    .get(consentPath(context))
    .set('Authorization', borrowerAuth(borrowerId));
}

function sendCode(context: Context) {
  return request(context.app)
    .post(`${consentPath(context)}/code`)
    .set('Authorization', borrowerAuth());
}

// The code in the newest code email.
function lastCode(context: Context) {
  const email = context.mailer.sent.findLast((sent) => sent.subject.includes('code'));
  const code = email?.text.match(/\b(\d{6})\b/)?.[1];
  if (!code) throw new Error('no code was emailed');
  return code;
}

// The code still waiting to be entered, or a new one.
async function currentCode(context: Context) {
  const state = await getConsent(context);
  if (!state.body.code) await sendCode(context);
  return context.mailer.sent.some((sent) => sent.subject.includes('code'))
    ? lastCode(context)
    : '000000';
}

async function signBody(context: Context, changes: Record<string, unknown> = {}) {
  const form = (await getConsent(context)).body.form;
  const code = 'code' in changes ? changes.code : await currentCode(context);
  return {
    code,
    formVersion: form.version,
    formSha256: form.sha256,
    accepted: requiredStatementIds(CURRENT_FORM),
    signerName: 'John Smith',
    signatureMethod: 'DRAWN',
    signature: signaturePng(),
    timeZone: 'America/Vancouver',
    ...changes,
  };
}

function sign(context: Context, body: object) {
  return request(context.app)
    .post(consentPath(context))
    .set('Authorization', borrowerAuth())
    .set('X-Client-Ip', '203.0.113.7')
    .set('X-Client-User-Agent', 'TestBrowser/1.0')
    .send(body);
}

function brokerRecords(context: Context) {
  return request(context.app)
    .get(`/api/v1/cases/${context.caseId}/consent`)
    .set('Authorization', brokerAuth());
}

describe('consent form', () => {
  it('serves the current form with its fingerprint, unsigned at first', async () => {
    const context = await setup();
    const response = await getConsent(context);

    expect(response.status).toBe(200);
    expect(response.body.form.version).toBe(CURRENT_FORM.version);
    expect(response.body.form.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(response.body.form.statements.length).toBe(CURRENT_FORM.statements.length);
    expect(response.body.accountName).toBe('John Smith');
    expect(response.body.signed).toBeNull();
    expect(response.body.uploaded).toBeNull();
  });

  it('has the same guards as the document routes', async () => {
    const pending = await setup({ approved: false });
    expect((await getConsent(pending)).body.error.code).toBe('not_approved');

    const other = await setup();
    const response = await getConsent(other, 'someone-else');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('case_not_found');
  });
});

describe('signing the consent', () => {
  it('saves a sealed record and a signed PDF, and opens the documents', async () => {
    const context = await setup();
    const response = await sign(context, await signBody(context));

    expect(response.status).toBe(201);
    expect(response.body.signerName).toBe('John Smith');
    expect(response.body.recordSha256).toMatch(/^[0-9a-f]{64}$/);

    // The borrower's documents page now sees the consent, as a PDF.
    const documents = await request(context.app)
      .get(`/api/v1/borrower/cases/${context.caseId}/documents`)
      .set('Authorization', borrowerAuth());
    expect(documents.body.consentUploaded).toBe(true);
    expect(documents.body.consent.mimeType).toBe('application/pdf');

    // Two copies of the PDF: the case's document and the record's own.
    expect(context.storage.count()).toBe(2);

    const again = await getConsent(context);
    expect(again.body.signed.consentId).toBe(response.body.consentId);

    const records = await brokerRecords(context);
    expect(records.status).toBe(200);
    const [record] = records.body.records;
    expect(record.verified).toBe(true);
    expect(record.checks).toEqual({
      form: true,
      signature: true,
      record: true,
      pdf: true,
      seal: true,
    });
    expect(record.ipAddress).toBe('203.0.113.7');
    expect(record.userAgent).toBe('TestBrowser/1.0');
    expect(record.timeZone).toBe('America/Vancouver');
    expect(record.accountEmail).toBe('john@example.com');
    expect(record.acceptedStatements).toEqual(requiredStatementIds(CURRENT_FORM));

    const pdfLink = await request(context.app)
      .get(`${consentPath(context)}/pdf`)
      .set('Authorization', borrowerAuth());
    expect(pdfLink.body.url).toContain(`consents/${response.body.consentId}.pdf`);
    const objectId = pdfLink.body.url.replace('https://storage.test/get/', '');
    const pdf = await PDFDocument.load(await context.storage.read(objectId));
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(pdf.getKeywords()).toContain(response.body.recordSha256);
  });

  it('can only be signed once', async () => {
    const context = await setup();
    expect((await sign(context, await signBody(context))).status).toBe(201);
    const second = await sign(context, await signBody(context));
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('consent_already_signed');
  });

  it('needs every statement ticked', async () => {
    const context = await setup();
    const accepted = requiredStatementIds(CURRENT_FORM).slice(1);
    const response = await sign(context, await signBody(context, { accepted }));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('statements_not_accepted');
  });

  it('refuses a form the borrower was not shown', async () => {
    const context = await setup();
    const response = await sign(context, await signBody(context, { formSha256: 'a'.repeat(64) }));
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('form_outdated');
  });

  it("needs the account holder's name", async () => {
    const context = await setup();
    const response = await sign(context, await signBody(context, { signerName: 'Jane Doe' }));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('name_mismatch');
    expect(response.body.error.message).toContain('John Smith');
  });

  it('refuses an empty or broken signature', async () => {
    const context = await setup();
    const blank = await sign(
      context,
      await signBody(context, { signature: signaturePng({ blank: true }) }),
    );
    expect(blank.status).toBe(400);
    expect(blank.body.error.code).toBe('invalid_signature');

    const notPng = await sign(
      context,
      await signBody(context, { signature: btoa('not a png image') }),
    );
    expect(notPng.body.error.code).toBe('invalid_signature');
  });
});

describe('checking a signed consent', () => {
  it('shows when a saved record was changed', async () => {
    const context = await setup();
    const signed = await sign(context, await signBody(context));
    context.consent.tamper(signed.body.consentId, { ipAddress: '198.51.100.1' });

    const [record] = (await brokerRecords(context)).body.records;
    expect(record.verified).toBe(false);
    expect(record.checks.record).toBe(false);
    expect(record.checks.form).toBe(true);
  });

  it('shows a forged fingerprint, because the seal no longer matches', async () => {
    const context = await setup();
    const signed = await sign(context, await signBody(context));
    context.consent.tamper(signed.body.consentId, {
      signerName: 'Someone Else',
      recordSha256: 'b'.repeat(64),
    });

    const [record] = (await brokerRecords(context)).body.records;
    expect(record.checks.seal).toBe(false);
    expect(record.verified).toBe(false);
  });

  it('shows when the stored PDF was replaced', async () => {
    const context = await setup();
    const signed = await sign(context, await signBody(context));
    context.storage.replace(`consents/${signed.body.consentId}.pdf`, new Uint8Array([1, 2, 3]));

    const [record] = (await brokerRecords(context)).body.records;
    expect(record.checks.pdf).toBe(false);
    expect(record.verified).toBe(false);
  });

  it('keeps the record after the broker deletes the consent document', async () => {
    const context = await setup();
    await sign(context, await signBody(context));
    const documents = await request(context.app)
      .get(`/api/v1/cases/${context.caseId}/documents`)
      .set('Authorization', brokerAuth());
    const removed = await request(context.app)
      .delete(`/api/v1/cases/${context.caseId}/documents/${documents.body.consent.documentId}`)
      .set('Authorization', brokerAuth());
    expect(removed.status).toBe(204);

    // The borrower signs again, with a new code; both signatures stay on record and check out.
    expect((await getConsent(context)).body.signed).toBeNull();
    context.consent.ageCodes(MINUTE + 1000);
    expect((await sign(context, await signBody(context))).status).toBe(201);
    const records = (await brokerRecords(context)).body.records;
    expect(records.length).toBe(2);
    expect(records.every((record: { verified: boolean }) => record.verified)).toBe(true);
  });
});

describe('emailed code', () => {
  it("emails a code to the account's address, and remembers it on reload", async () => {
    const context = await setup();
    const sent = await sendCode(context);

    expect(sent.status).toBe(201);
    expect(sent.body.sentTo).toBe('john@example.com');
    const minutes = (Date.parse(sent.body.expiresAt) - Date.parse(sent.body.sentAt)) / MINUTE;
    expect(minutes).toBe(10);
    expect(context.mailer.sent).toHaveLength(1);
    expect(context.mailer.sent[0].to).toBe('john@example.com');
    expect(context.mailer.sent[0].subject).toContain(lastCode(context));

    const state = await getConsent(context);
    expect(state.body.accountEmail).toBe('john@example.com');
    expect(state.body.code.sentTo).toBe('john@example.com');
  });

  it('is needed to sign', async () => {
    const context = await setup();
    const response = await sign(context, await signBody(context, { code: '123456' }));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('code_required');
  });

  it('refuses a wrong code, and stops after five wrong tries', async () => {
    const context = await setup();
    await sendCode(context);
    const right = lastCode(context);
    const wrong = right === '000000' ? '111111' : '000000';

    const first = await sign(context, await signBody(context, { code: wrong }));
    expect(first.status).toBe(400);
    expect(first.body.error.code).toBe('code_wrong');
    expect(first.body.error.message).toContain('4 tries left');
    for (let attempt = 2; attempt <= 4; attempt += 1) {
      await sign(context, await signBody(context, { code: wrong }));
    }
    const fifth = await sign(context, await signBody(context, { code: wrong }));
    expect(fifth.status).toBe(429);
    expect(fifth.body.error.code).toBe('code_locked');

    // Even the right code no longer works: a new one has to be sent.
    const late = await sign(context, await signBody(context, { code: right }));
    expect(late.body.error.code).toBe('code_locked');
    expect((await getConsent(context)).body.code).toBeNull();
  });

  it('expires after ten minutes', async () => {
    const context = await setup();
    await sendCode(context);
    context.consent.ageCodes(10 * MINUTE + 1000);
    const response = await sign(context, await signBody(context, { code: lastCode(context) }));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('code_expired');
  });

  it('waits a minute between codes, and sends at most five an hour', async () => {
    const context = await setup();
    expect((await sendCode(context)).status).toBe(201);
    const soon = await sendCode(context);
    expect(soon.status).toBe(429);
    expect(soon.body.error.code).toBe('code_too_soon');

    for (let count = 2; count <= 5; count += 1) {
      context.consent.ageCodes(MINUTE + 1000);
      expect((await sendCode(context)).status).toBe(201);
    }
    context.consent.ageCodes(MINUTE + 1000);
    const sixth = await sendCode(context);
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('too_many_codes');
  });

  it('works once', async () => {
    const context = await setup();
    const body = await signBody(context);
    expect((await sign(context, body)).status).toBe(201);

    const documents = await request(context.app)
      .get(`/api/v1/cases/${context.caseId}/documents`)
      .set('Authorization', brokerAuth());
    await request(context.app)
      .delete(`/api/v1/cases/${context.caseId}/documents/${documents.body.consent.documentId}`)
      .set('Authorization', brokerAuth());
    const again = await sign(context, body);
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('code_required');
  });

  it('is part of the signing record and its fingerprint', async () => {
    const context = await setup();
    const signed = await sign(context, await signBody(context));
    const [record] = (await brokerRecords(context)).body.records;
    expect(record.verified).toBe(true);
    expect(record.emailCheck).toMatchObject({ sentTo: 'john@example.com', messageId: 'email-1' });

    // Changing where the code went breaks the record fingerprint.
    context.consent.tamper(signed.body.consentId, { emailCodeSentTo: 'someone@example.com' });
    const [changed] = (await brokerRecords(context)).body.records;
    expect(changed.checks.record).toBe(false);
  });

  it('leaves the fingerprint of records signed before codes as it was', async () => {
    const context = await setup();
    await sign(context, await signBody(context));
    const [row] = await context.consent.listForCase(context.caseId);
    const before = {
      ...row,
      emailCodeId: null,
      emailCodeSentTo: null,
      emailCodeSentAt: null,
      emailCodeMessageId: null,
    };
    const withoutCheck = evidenceOf(row);
    delete withoutCheck.emailCheck;
    expect(evidenceOf(before)).not.toHaveProperty('emailCheck');
    expect(evidenceSha256(evidenceOf(before))).toBe(evidenceSha256(withoutCheck));
  });

  it('cannot be sent when email is not set up', async () => {
    const context = await setup({ email: false });
    const response = await sendCode(context);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('email_unavailable');
  });
});

describe('signed copy by email', () => {
  it('emails the borrower the signed PDF, and keeps a note of it', async () => {
    const context = await setup();
    const signed = await sign(context, await signBody(context));
    expect(signed.body.copy.sentTo).toBe('john@example.com');

    const email = context.mailer.sent.at(-1)!;
    expect(email.to).toBe('john@example.com');
    expect(email.subject).toBe('Your signed consent form');
    expect(email.text).toContain(signed.body.consentId);
    expect(email.text).toContain('If you did not sign this');
    const [attachment] = email.attachments ?? [];
    expect(attachment.filename).toMatch(/^Signed consent \d{4}-\d{2}-\d{2}\.pdf$/);

    const [record] = (await brokerRecords(context)).body.records;
    expect(sha256(attachment.content)).toBe(record.pdfSha256);
    expect(record.copies).toHaveLength(1);
    expect(record.copies[0]).toMatchObject({ sentTo: 'john@example.com', error: null });
    expect((await getConsent(context)).body.signed.copy.sentTo).toBe('john@example.com');
  });

  it('still signs when the copy cannot be emailed', async () => {
    const context = await setup();
    const body = await signBody(context);
    context.mailer.failWhen = (email) => email.subject === 'Your signed consent form';
    const signed = await sign(context, body);

    expect(signed.status).toBe(201);
    expect(signed.body.copy).toBeNull();
    const [record] = (await brokerRecords(context)).body.records;
    expect(record.copies[0].messageId).toBeNull();
    expect(record.copies[0].error).toContain('Resend is down');
  });
});

describe('name check', () => {
  it('allows a middle name, case and accents, but not another name', () => {
    expect(nameMatches('john smith', 'John', 'Smith')).toBe(true);
    expect(nameMatches('John  Peter Smith', 'John', 'Smith')).toBe(true);
    expect(nameMatches('Zoe Lefevre', 'Zoë', 'Lefèvre')).toBe(true);
    expect(nameMatches("Sean O'Brien", 'Sean', 'OBrien')).toBe(true);
    expect(nameMatches('John', 'John', 'Smith')).toBe(false);
    expect(nameMatches('Smith John', 'John', 'Smith')).toBe(false);
  });
});
