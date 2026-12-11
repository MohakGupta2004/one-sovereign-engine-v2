import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';

import type { AiClient } from '../src/ai/openai-client';
import { createTestApp } from './helpers/test-app';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

const APPLICANTS_PDF_TEXT =
  'Applicant one is John Smith and applicant two is Jane Smith. This first page has enough text.';

// A PDF with a real text layer, so the extractor reads it instead of using vision.
async function createTextPdf(text: string) {
  const document = await PDFDocument.create();
  const page = document.addPage();
  page.drawText(text, { x: 50, y: 700 });
  const bytes = await document.save();
  return Buffer.from(bytes);
}

function fakeAi(names: string[]): AiClient {
  const result = {
    data: { applicants: names.map((name) => ({ name })) },
    usage: { input_tokens: 0, output_tokens: 0 },
  };
  const methods = {
    parseText: async () => result,
    parseImages: async () => result,
    parseFile: async () => result,
  };
  return methods as unknown as AiClient;
}

async function createCase(app: ReturnType<typeof createTestApp>, noOfApplicant: number) {
  const response = await request(app)
    .post('/api/v1/extract/cases')
    .send({ caseName: 'Smith purchase', noOfApplicant });
  return response.body.caseId as string;
}

describe('extract cases', () => {
  it('creates a case and returns only the id', async () => {
    const response = await request(createTestApp())
      .post('/api/v1/extract/cases')
      .send({ caseName: 'Smith purchase', noOfApplicant: 2 });

    expect(response.status).toBe(201);
    expect(response.body.caseId).toMatch(UUID_PATTERN);
  });

  it('rejects an invalid create body', async () => {
    const response = await request(createTestApp())
      .post('/api/v1/extract/cases')
      .send({ caseName: '', noOfApplicant: 0 });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_body');
  });

  it('lists and gets cases', async () => {
    const app = createTestApp();
    const caseId = await createCase(app, 2);

    const list = await request(app).get('/api/v1/extract/cases');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].caseName).toBe('Smith purchase');

    const single = await request(app).get(`/api/v1/extract/cases/${caseId}`);
    expect(single.status).toBe(200);
    expect(single.body.caseId).toBe(caseId);
  });

  it('updates a case', async () => {
    const app = createTestApp();
    const caseId = await createCase(app, 2);

    const response = await request(app).patch(`/api/v1/extract/cases/${caseId}`).send({
      caseName: 'New name',
      noOfApplicant: 3,
      completionDate: '2027-01-02',
      purchasePrice: 500000,
      depositGiven: 50000,
      serviceCost: 1500,
      requestedLoanAmount: 450000,
    });

    expect(response.status).toBe(200);
    expect(response.body.caseName).toBe('New name');
    expect(response.body.noOfApplicant).toBe(3);
    expect(Number(response.body.purchasePrice)).toBe(500000);
    expect(response.body.completionDate).toBeTruthy();
  });

  it('deletes a case and its applications', async () => {
    const app = createTestApp({ ai: fakeAi(['John Smith']) });
    const caseId = await createCase(app, 1);

    const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);
    await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });

    const deleted = await request(app).delete(`/api/v1/extract/cases/${caseId}`);
    expect(deleted.status).toBe(204);

    const missing = await request(app).get(`/api/v1/extract/cases/${caseId}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('case_not_found');

    const applications = await request(app).get(`/api/v1/extract/applications?case_id=${caseId}`);
    expect(applications.body).toEqual([]);
  });

  it('returns 404 for a missing case', async () => {
    const app = createTestApp();

    const get = await request(app).get(`/api/v1/extract/cases/${MISSING_ID}`);
    const patch = await request(app)
      .patch(`/api/v1/extract/cases/${MISSING_ID}`)
      .send({ caseName: 'x' });
    const remove = await request(app).delete(`/api/v1/extract/cases/${MISSING_ID}`);

    expect(get.status).toBe(404);
    expect(patch.status).toBe(404);
    expect(remove.status).toBe(404);
    expect(get.body.error.code).toBe('case_not_found');
  });

  it('rejects an invalid id', async () => {
    const response = await request(createTestApp()).get('/api/v1/extract/cases/not-a-uuid');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_id');
  });
});

describe('extract applications', () => {
  it('extracts and saves applicants from an uploaded PDF', async () => {
    const app = createTestApp({ ai: fakeAi(['John Smith', 'Jane Smith']) });
    const caseId = await createCase(app, 2);
    const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);

    const response = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    expect(response.body).toHaveLength(2);
    expect(response.body[0].name).toBe('John Smith');
    expect(response.body[1].name).toBe('Jane Smith');

    const list = await request(app).get(`/api/v1/extract/applications?case_id=${caseId}`);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(2);
    expect(list.body[0].applicationId < list.body[1].applicationId).toBe(true);
  });

  it('accepts the applications[] field name', async () => {
    const app = createTestApp({ ai: fakeAi(['John Smith']) });
    const caseId = await createCase(app, 1);
    const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);

    const response = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications[]', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    expect(response.body).toHaveLength(1);
  });

  it('saves nothing when the applicant count is wrong', async () => {
    const app = createTestApp({ ai: fakeAi(['John Smith']) });
    const caseId = await createCase(app, 2);
    const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);

    const response = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('applicant_count_mismatch');
    expect(response.body.error.message).toBe('Expected 2 applicants but found 1 in the documents.');

    const list = await request(app).get(`/api/v1/extract/applications?case_id=${caseId}`);
    expect(list.body).toEqual([]);
  });

  it('rejects a second upload for the same case', async () => {
    const app = createTestApp({ ai: fakeAi(['John Smith']) });
    const caseId = await createCase(app, 1);
    const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);

    const first = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });
    expect(first.status).toBe(201);

    const second = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications', pdf, { filename: 'b.pdf', contentType: 'application/pdf' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('applications_exist');
  });

  it('rejects an upload with no files', async () => {
    const app = createTestApp({ ai: fakeAi([]) });
    const caseId = await createCase(app, 1);

    const response = await request(app).post(`/api/v1/extract/applications?case_id=${caseId}`);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('no_files');
  });

  it('returns 503 when AI extraction is not configured', async () => {
    const app = createTestApp();
    const caseId = await createCase(app, 1);
    const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);

    const response = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('ai_unavailable');
  });

  it('rejects an unsupported file type', async () => {
    const app = createTestApp({ ai: fakeAi(['John Smith']) });
    const caseId = await createCase(app, 1);

    const response = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications', Buffer.from('hello'), {
        filename: 'a.txt',
        contentType: 'text/plain',
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('unsupported_file');
  });

  it('gets, updates and deletes an application', async () => {
    const app = createTestApp({ ai: fakeAi(['John Smith']) });
    const caseId = await createCase(app, 1);
    const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);

    const created = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .attach('applications', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });
    const applicationId = created.body[0].applicationId;

    const got = await request(app).get(`/api/v1/extract/applications/${applicationId}`);
    expect(got.status).toBe(200);
    expect(got.body.name).toBe('John Smith');

    const updated = await request(app)
      .patch(`/api/v1/extract/applications/${applicationId}`)
      .send({ name: 'John A. Smith', netWorth: 5000, annualIncome: 90000, creditScore: 700 });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe('John A. Smith');
    expect(updated.body.creditScore).toBe(700);
    expect(Number(updated.body.netWorth)).toBe(5000);

    const deleted = await request(app).delete(`/api/v1/extract/applications/${applicationId}`);
    expect(deleted.status).toBe(204);

    const missing = await request(app).get(`/api/v1/extract/applications/${applicationId}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('application_not_found');
  });

  it('returns 404 for a missing application', async () => {
    const app = createTestApp();

    const get = await request(app).get(`/api/v1/extract/applications/${MISSING_ID}`);
    const patch = await request(app)
      .patch(`/api/v1/extract/applications/${MISSING_ID}`)
      .send({ name: 'x' });
    const remove = await request(app).delete(`/api/v1/extract/applications/${MISSING_ID}`);

    expect(get.status).toBe(404);
    expect(patch.status).toBe(404);
    expect(remove.status).toBe(404);
  });

  it('needs case_id to list applications', async () => {
    const response = await request(createTestApp()).get('/api/v1/extract/applications');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_id');
  });
});
