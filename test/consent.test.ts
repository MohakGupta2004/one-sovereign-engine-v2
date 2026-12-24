import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';

import { CURRENT_FORM, requiredStatementIds } from '../src/modules/consent/consent-form';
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

async function setup(options: { approved?: boolean } = {}) {
  const extract = new InMemoryExtractRepository();
  const documents = new InMemoryDocumentRepository(extract);
  const consent = new InMemoryConsentRepository(documents);
  const storage = new InMemoryDocumentStorage();
  const app = createTestApp({ extract, documents, consent, storage });

  const caseRow = await extract.createCase({ caseName: 'Smith purchase', noOfApplicant: 1 });
  const caseId = caseRow.caseId;
  await extract.setBorrower(caseId, 'test-borrower');
  if (options.approved !== false) documents.setDecision(caseId, 'APPROVED');
  return { app, documents, consent, storage, caseId };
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

async function signBody(context: Context, changes: Record<string, unknown> = {}) {
  const form = (await getConsent(context)).body.form;
  return {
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

    // The borrower signs again; both signatures stay on record and both check out.
    expect((await getConsent(context)).body.signed).toBeNull();
    expect((await sign(context, await signBody(context))).status).toBe(201);
    const records = (await brokerRecords(context)).body.records;
    expect(records.length).toBe(2);
    expect(records.every((record: { verified: boolean }) => record.verified)).toBe(true);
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
