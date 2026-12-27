import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';

import type { AiClient } from '../src/ai/openai-client';
import {
  type DealType,
  Prisma,
  type PurchaseType,
  type TransactionType,
} from '../src/generated/prisma/client';
import { InMemoryPropertyRepository, brokerAuth, createTestApp } from './helpers/test-app';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

const APPLICANTS_PDF_TEXT =
  'Applicant one is John Smith and applicant two is Jane Smith. This first page has enough text.';

// Over 300 characters, so the CPS extractor treats the page as text.
const CPS_PDF_TEXT =
  'This contract of purchase and sale covers the property at 123 Main Street. '.repeat(5);

// A scanned page signed online: the only text layer is the e-signature stamp.
const SIGNATURE_STAMP_TEXT =
  'Authentisign ID: 9C24FCE4-FF91-ED11-AC20-0050F2765AB1 Authentisign ID: A731F3E3-1996-ED11-BF7A-0050F2765AB1';

// A PDF with a real text layer, so the extractor reads it instead of using vision.
async function createTextPdf(text: string) {
  const document = await PDFDocument.create();
  const page = document.addPage();
  // Wrap long text: pdf.js drops text that runs off the page.
  page.drawText(text, { x: 50, y: 700, size: 12, maxWidth: 500, lineHeight: 14 });
  const bytes = await document.save();
  return Buffer.from(bytes);
}

type FakeApplicant = { name: string; role?: 'ASSIGNOR' | 'ASSIGNEE' };

// The application extractor reads every uploaded form in one AI call.
function fakeApplicantsAi(applicants: FakeApplicant[]): AiClient {
  const result = {
    data: {
      documents: applicants.map((a) => ({ primaryBorrowerName: a.name, role: a.role })),
    },
    usage: { input_tokens: 0, output_tokens: 0 },
  };
  const methods = {
    parseText: async () => result,
    parseImages: async () => result,
    parseFile: async () => result,
  };
  return methods as unknown as AiClient;
}

async function createCase(
  app: ReturnType<typeof createTestApp>,
  noOfApplicant: number,
  options: {
    dealType?: DealType;
    transactionType?: TransactionType;
    purchaseType?: PurchaseType;
  } = {},
) {
  const response = await request(app)
    .post('/api/v1/extract/cases')
    .set('Authorization', brokerAuth())
    .send({ caseName: 'Smith purchase', noOfApplicant, ...options });
  return response.body.caseId as string;
}

type CpsContract = {
  subject_removal_date?: string;
  purchaser_company?: string;
  property_number: number;
  purchase_price: number | null;
  deposits: number[];
  completion_date: string | null;
};

// Records which AI method was called, so tests can check the text or vision path.
function fakeCpsAi(contracts: CpsContract[]) {
  const calls: string[] = [];
  const noDetails = { subject_removal_date: null, purchaser_company: null };
  const result = {
    data: {
      contracts: contracts.map((contract) => ({ ...noDetails, ...contract })),
      assignors: [],
      assignees: [],
    },
    usage: { input_tokens: 1000, output_tokens: 100 },
  };
  const methods = {
    parseText: async () => {
      calls.push('parseText');
      return result;
    },
    parseImages: async () => {
      calls.push('parseImages');
      return result;
    },
    parseFile: async () => {
      calls.push('parseFile');
      return result;
    },
  };
  return { ai: methods as unknown as AiClient, calls };
}

const NO_DETAILS = {
  as_completed_value: null,
  as_completed_includes_gst: null,
  land_value: null,
  appraiser: null,
  description: null,
  lot_size: null,
  lot_size_unit: null,
  living_space: null,
  living_space_unit: null,
  year_built: null,
  bedrooms: null,
  bathrooms: null,
};

function fakeAppraisalAi(
  properties: {
    proposed_address: string | null;
    legal_description: string | null;
    pid: string | null;
    appraised_value: number | null;
  }[],
): AiClient {
  const result = {
    data: { properties: properties.map((property) => ({ ...NO_DETAILS, ...property })) },
    usage: { input_tokens: 1000, output_tokens: 100 },
  };
  const methods = {
    parseText: async () => result,
    parseImages: async () => result,
    parseFile: async () => result,
  };
  return methods as unknown as AiClient;
}

async function seedProperty(
  repository: InMemoryPropertyRepository,
  caseId: string,
  proposedAddress: string,
  purchasePrice: number | null = null,
  depositGiven: number | null = null,
) {
  let price: Prisma.Decimal | null = null;
  if (purchasePrice !== null) price = new Prisma.Decimal(purchasePrice);

  let deposit: Prisma.Decimal | null = null;
  if (depositGiven !== null) deposit = new Prisma.Decimal(depositGiven);

  return repository.create(caseId, {
    proposedAddress,
    legalAddress: null,
    purchasePrice: price,
    depositGiven: deposit,
    valuation: 'TBC',
  });
}

describe('extract cases', () => {
  it('creates a case and returns only the id', async () => {
    const response = await request(createTestApp())
      .post('/api/v1/extract/cases')
      .set('Authorization', brokerAuth())
      .send({ caseName: 'Smith purchase', noOfApplicant: 2 });

    expect(response.status).toBe(201);
    expect(response.body.caseId).toMatch(UUID_PATTERN);
  });

  it('saves the deal type and defaults a case to a land purchase', async () => {
    const app = createTestApp();

    const house = await request(app)
      .post('/api/v1/extract/cases')
      .set('Authorization', brokerAuth())
      .send({
        caseName: 'House assignment',
        noOfApplicant: 2,
        dealType: 'HOUSE',
        purchaseType: 'ASSIGNMENT',
      });
    expect(house.status).toBe(201);

    const houseRow = await request(app)
      .get(`/api/v1/extract/cases/${house.body.caseId}`)
      .set('Authorization', brokerAuth());
    expect(houseRow.body.dealType).toBe('HOUSE');
    expect(houseRow.body.purchaseType).toBe('ASSIGNMENT');

    const plain = await request(app)
      .post('/api/v1/extract/cases')
      .set('Authorization', brokerAuth())
      .send({ caseName: 'Land purchase', noOfApplicant: 1 });

    const plainRow = await request(app)
      .get(`/api/v1/extract/cases/${plain.body.caseId}`)
      .set('Authorization', brokerAuth());
    expect(plainRow.body.dealType).toBe('LAND');
    expect(plainRow.body.transactionType).toBe('PURCHASE');
    expect(plainRow.body.purchaseType).toBe('INDIVIDUAL');
  });

  it('rejects an invalid create body', async () => {
    const response = await request(createTestApp())
      .post('/api/v1/extract/cases')
      .set('Authorization', brokerAuth())
      .send({ caseName: '', noOfApplicant: 0 });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_body');
  });

  it('lists and gets cases', async () => {
    const app = createTestApp();
    const caseId = await createCase(app, 2);

    const list = await request(app).get('/api/v1/extract/cases').set('Authorization', brokerAuth());
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].caseName).toBe('Smith purchase');

    const single = await request(app)
      .get(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(single.status).toBe(200);
    expect(single.body.caseId).toBe(caseId);
  });

  it('updates a case', async () => {
    const app = createTestApp();
    const caseId = await createCase(app, 2);

    const response = await request(app)
      .patch(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth())
      .send({
        caseName: 'New name',
        noOfApplicant: 3,
        completionDate: '2027-01-02',
        serviceCost: 1500,
        requestedLoanAmount: 450000,
      });

    expect(response.status).toBe(200);
    expect(response.body.caseName).toBe('New name');
    expect(response.body.noOfApplicant).toBe(3);
    expect(response.body.completionDate).toBeTruthy();
  });

  it('deletes a case and its applications', async () => {
    const app = createTestApp({ ai: fakeApplicantsAi([{ name: 'John Smith' }]) });
    const caseId = await createCase(app, 1);
    await uploadApplications(app, caseId);

    const deleted = await request(app)
      .delete(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(deleted.status).toBe(204);

    const missing = await request(app)
      .get(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('case_not_found');

    const applications = await request(app)
      .get(`/api/v1/extract/applications?case_id=${caseId}`)
      .set('Authorization', brokerAuth());
    expect(applications.body).toEqual([]);
  });

  it('returns 404 for a missing case', async () => {
    const app = createTestApp();

    const get = await request(app)
      .get(`/api/v1/extract/cases/${MISSING_ID}`)
      .set('Authorization', brokerAuth());
    const patch = await request(app)
      .patch(`/api/v1/extract/cases/${MISSING_ID}`)
      .set('Authorization', brokerAuth())
      .send({ caseName: 'x' });
    const remove = await request(app)
      .delete(`/api/v1/extract/cases/${MISSING_ID}`)
      .set('Authorization', brokerAuth());

    expect(get.status).toBe(404);
    expect(patch.status).toBe(404);
    expect(remove.status).toBe(404);
    expect(get.body.error.code).toBe('case_not_found');
  });

  it('rejects an invalid id', async () => {
    const response = await request(createTestApp())
      .get('/api/v1/extract/cases/not-a-uuid')
      .set('Authorization', brokerAuth());
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_id');
  });
});

async function uploadApplications(app: ReturnType<typeof createTestApp>, caseId: string) {
  const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);

  return request(app)
    .post(`/api/v1/extract/applications?case_id=${caseId}`)
    .set('Authorization', brokerAuth())
    .attach('applications', pdf, { filename: 'application.pdf', contentType: 'application/pdf' });
}

async function listApplications(app: ReturnType<typeof createTestApp>, caseId: string) {
  return request(app)
    .get(`/api/v1/extract/applications?case_id=${caseId}`)
    .set('Authorization', brokerAuth());
}

describe('extract applications', () => {
  it('extracts and saves applicants from an uploaded PDF', async () => {
    const app = createTestApp({
      ai: fakeApplicantsAi([{ name: 'John Smith' }, { name: 'Jane Smith' }]),
    });
    const caseId = await createCase(app, 2);

    const response = await uploadApplications(app, caseId);

    expect(response.status).toBe(201);
    expect(response.body).toHaveLength(2);
    expect(response.body[0].name).toBe('John Smith');
    expect(response.body[1].name).toBe('Jane Smith');

    const list = await listApplications(app, caseId);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(2);
    expect(list.body[0].applicationId < list.body[1].applicationId).toBe(true);
  });

  it('accepts the applications[] field name', async () => {
    const app = createTestApp({ ai: fakeApplicantsAi([{ name: 'John Smith' }]) });
    const caseId = await createCase(app, 1);
    const pdf = await createTextPdf(APPLICANTS_PDF_TEXT);

    const response = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('applications[]', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    expect(response.body).toHaveLength(1);
  });

  it('saves nothing when the applicant count is wrong', async () => {
    const app = createTestApp({ ai: fakeApplicantsAi([{ name: 'John Smith' }]) });
    const caseId = await createCase(app, 2);

    const response = await uploadApplications(app, caseId);

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('applicant_count_mismatch');
    expect(response.body.error.message).toBe('Expected 2 applicants but found 1 in the documents.');

    const list = await listApplications(app, caseId);
    expect(list.body).toEqual([]);
  });

  it('saves the assignment roles of an assignor and an assignee', async () => {
    const app = createTestApp({
      ai: fakeApplicantsAi([
        { name: 'John Smith', role: 'ASSIGNOR' },
        { name: 'Jane Doe', role: 'ASSIGNEE' },
      ]),
    });
    const caseId = await createCase(app, 2, { dealType: 'HOUSE', purchaseType: 'ASSIGNMENT' });

    const response = await uploadApplications(app, caseId);

    expect(response.status).toBe(201);
    expect(response.body).toHaveLength(2);
    expect(response.body[0].assignmentRole).toBe('ASSIGNOR');
    expect(response.body[1].assignmentRole).toBe('ASSIGNEE');
  });

  // The forms rarely say who assigns: the roles come from the assignment agreement (see extract cps).
  it('saves the applicants of an assignment whose forms name no role', async () => {
    const app = createTestApp({
      ai: fakeApplicantsAi([{ name: 'Jane Doe' }, { name: 'Mark Lee' }]),
    });
    const caseId = await createCase(app, 2, { dealType: 'HOUSE', purchaseType: 'ASSIGNMENT' });

    const response = await uploadApplications(app, caseId);

    expect(response.status).toBe(201);
    expect(
      response.body.map((applicant: { assignmentRole: string | null }) => applicant.assignmentRole),
    ).toEqual([null, null]);
  });

  it('keeps both sides of an assignment when a role is changed by hand', async () => {
    const app = createTestApp({
      ai: fakeApplicantsAi([
        { name: 'John Smith', role: 'ASSIGNOR' },
        { name: 'Jane Doe', role: 'ASSIGNEE' },
      ]),
    });
    const caseId = await createCase(app, 2, { dealType: 'HOUSE', purchaseType: 'ASSIGNMENT' });
    const uploaded = await uploadApplications(app, caseId);
    const [john, jane] = uploaded.body;
    const setRole = (applicationId: string, assignmentRole: string | null) =>
      request(app)
        .patch(`/api/v1/extract/applications/${applicationId}`)
        .set('Authorization', brokerAuth())
        .send({ assignmentRole });

    const sameSide = await setRole(jane.applicationId, 'ASSIGNOR');
    expect(sameSide.status).toBe(409);
    expect(sameSide.body.error.code).toBe('assignment_needs_both_sides');

    // Swapping: clear one, move the other, then fill the empty one.
    await setRole(john.applicationId, null).expect(200);
    await setRole(jane.applicationId, 'ASSIGNOR').expect(200);
    await setRole(john.applicationId, 'ASSIGNOR').expect(409);
    await setRole(john.applicationId, 'ASSIGNEE').expect(200);
  });

  it('tells the model to skip spouses and partners', async () => {
    const systemPrompts: string[] = [];
    const prompts: string[] = [];
    const result = {
      data: { documents: [{ primaryBorrowerName: 'John Smith' }] },
      usage: { input_tokens: 0, output_tokens: 0 },
    };
    const ai = {
      parseText: async (_model: string, systemPrompt: string, prompt: string) => {
        systemPrompts.push(systemPrompt);
        prompts.push(prompt);
        return result;
      },
    } as unknown as AiClient;
    const app = createTestApp({ ai });
    const caseId = await createCase(app, 1);

    await uploadApplications(app, caseId);

    expect(systemPrompts).toHaveLength(1);
    expect(systemPrompts[0]).toContain('spouse');
    expect(prompts[0]).not.toContain('Expected number');
  });

  it('saves a borrower once when two documents name the same person', async () => {
    const app = createTestApp({
      ai: fakeApplicantsAi([{ name: 'John Smith' }, { name: '  john   SMITH ' }]),
    });
    const caseId = await createCase(app, 1);

    const response = await uploadApplications(app, caseId);

    expect(response.status).toBe(201);
    expect(response.body).toHaveLength(1);
    expect(response.body[0].name).toBe('John Smith');
  });

  it('rejects a second upload for the same case', async () => {
    const app = createTestApp({ ai: fakeApplicantsAi([{ name: 'John Smith' }]) });
    const caseId = await createCase(app, 1);

    const first = await uploadApplications(app, caseId);
    expect(first.status).toBe(201);

    const second = await uploadApplications(app, caseId);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('applications_exist');
  });

  it('rejects an upload with no files', async () => {
    const app = createTestApp({ ai: fakeApplicantsAi([]) });
    const caseId = await createCase(app, 1);

    const response = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .set('Authorization', brokerAuth());
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('no_files');
  });

  it('returns 503 when AI extraction is not configured', async () => {
    const app = createTestApp();
    const caseId = await createCase(app, 1);

    const response = await uploadApplications(app, caseId);

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('ai_unavailable');
  });

  it('rejects an unsupported file type', async () => {
    const app = createTestApp({ ai: fakeApplicantsAi([]) });
    const caseId = await createCase(app, 1);

    const response = await request(app)
      .post(`/api/v1/extract/applications?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('applications', Buffer.from('hello'), {
        filename: 'a.txt',
        contentType: 'text/plain',
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('unsupported_file');
  });

  it('gets, updates and deletes an application', async () => {
    const app = createTestApp({
      ai: fakeApplicantsAi([{ name: 'John Smith' }]),
    });
    const caseId = await createCase(app, 1);

    const created = await uploadApplications(app, caseId);
    const applicationId = created.body[0].applicationId;

    const got = await request(app)
      .get(`/api/v1/extract/applications/${applicationId}`)
      .set('Authorization', brokerAuth());
    expect(got.status).toBe(200);
    expect(got.body.name).toBe('John Smith');

    const updated = await request(app)
      .patch(`/api/v1/extract/applications/${applicationId}`)
      .set('Authorization', brokerAuth())
      .send({ name: 'John A. Smith', annualIncome: 90000, creditScore: 700 });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe('John A. Smith');
    expect(updated.body.creditScore).toBe(700);

    const deleted = await request(app)
      .delete(`/api/v1/extract/applications/${applicationId}`)
      .set('Authorization', brokerAuth());
    expect(deleted.status).toBe(204);

    const missing = await request(app)
      .get(`/api/v1/extract/applications/${applicationId}`)
      .set('Authorization', brokerAuth());
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('application_not_found');
  });

  it('returns 404 for a missing application', async () => {
    const app = createTestApp();

    const get = await request(app)
      .get(`/api/v1/extract/applications/${MISSING_ID}`)
      .set('Authorization', brokerAuth());
    const patch = await request(app)
      .patch(`/api/v1/extract/applications/${MISSING_ID}`)
      .set('Authorization', brokerAuth())
      .send({ name: 'x' });
    const remove = await request(app)
      .delete(`/api/v1/extract/applications/${MISSING_ID}`)
      .set('Authorization', brokerAuth());

    expect(get.status).toBe(404);
    expect(patch.status).toBe(404);
    expect(remove.status).toBe(404);
  });

  it('needs case_id to list applications', async () => {
    const response = await request(createTestApp())
      .get('/api/v1/extract/applications')
      .set('Authorization', brokerAuth());
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_id');
  });
});

describe('extract cps', () => {
  it('extracts a text CPS and saves the purchase price and deposits', async () => {
    const { ai, calls } = fakeCpsAi([
      {
        property_number: 1,
        purchase_price: 800000,
        deposits: [20000, 20000],
        completion_date: '2027-03-15',
      },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    expect(calls).toEqual(['parseText']);
    expect(response.body).toHaveLength(1);
    expect(Number(response.body[0].purchasePrice)).toBe(800000);
    expect(Number(response.body[0].depositGiven)).toBe(40000);

    const cost = await request(app)
      .get(`/api/v1/extract/cases/${caseId}/ai-cost`)
      .set('Authorization', brokerAuth());
    expect(cost.status).toBe(200);
    expect(Number(cost.body.aiCost)).toBeGreaterThan(0);

    const caseResponse = await request(app)
      .get(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(caseResponse.body.completionDate.startsWith('2027-03-15')).toBe(true);
  });

  it('reads the assignor and the assignee from the assignment agreement', async () => {
    // One fake for both readers: the applications read "documents", the contract reader the rest.
    const result = {
      data: {
        documents: [
          { primaryBorrowerName: 'John Smith', role: null },
          { primaryBorrowerName: 'Jane Doe', role: null },
        ],
        contracts: [
          {
            property_number: 1,
            purchase_price: 800000,
            deposits: [],
            completion_date: null,
            subject_removal_date: null,
            purchaser_company: null,
          },
        ],
        assignors: ['John A. Smith'],
        // The assignor is named among the new buyers too: he stays the assignor.
        assignees: ['John Smith', 'Jane Doe'],
      },
      usage: { input_tokens: 1000, output_tokens: 100 },
    };
    const ai = {
      parseText: async () => result,
      parseImages: async () => result,
      parseFile: async () => result,
    } as unknown as AiClient;
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 2, { dealType: 'HOUSE', purchaseType: 'ASSIGNMENT' });
    await uploadApplications(app, caseId);
    await seedProperty(propertyRepository, caseId, '123 Main Street');

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });
    expect(response.status).toBe(201);

    const list = await listApplications(app, caseId);
    const roles = Object.fromEntries(
      list.body.map((applicant: { name: string; assignmentRole: string | null }) => [
        applicant.name,
        applicant.assignmentRole,
      ]),
    );
    expect(roles).toEqual({ 'John Smith': 'ASSIGNOR', 'Jane Doe': 'ASSIGNEE' });
  });

  it('keeps a role already set when the agreement says otherwise', async () => {
    const result = {
      data: {
        documents: [
          { primaryBorrowerName: 'John Smith', role: 'ASSIGNEE' },
          { primaryBorrowerName: 'Jane Doe', role: null },
        ],
        contracts: [
          {
            property_number: 1,
            purchase_price: 800000,
            deposits: [],
            completion_date: null,
            subject_removal_date: null,
            purchaser_company: null,
          },
        ],
        assignors: ['John Smith'],
        assignees: ['Jane Doe'],
      },
      usage: { input_tokens: 1000, output_tokens: 100 },
    };
    const ai = {
      parseText: async () => result,
      parseImages: async () => result,
      parseFile: async () => result,
    } as unknown as AiClient;
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 2, { dealType: 'HOUSE', purchaseType: 'ASSIGNMENT' });
    await uploadApplications(app, caseId);
    await seedProperty(propertyRepository, caseId, '123 Main Street');

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    const list = await listApplications(app, caseId);
    const roles = Object.fromEntries(
      list.body.map((applicant: { name: string; assignmentRole: string | null }) => [
        applicant.name,
        applicant.assignmentRole,
      ]),
    );
    expect(roles).toEqual({ 'John Smith': 'ASSIGNEE', 'Jane Doe': 'ASSIGNEE' });
  });

  it('saves the subject removal date and a company buyer', async () => {
    const { ai } = fakeCpsAi([
      {
        property_number: 1,
        purchase_price: 800000,
        deposits: [],
        completion_date: null,
        subject_removal_date: '2027-02-01',
        purchaser_company: 'Smith Holdings Ltd.',
      },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    const caseResponse = await request(app)
      .get(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(caseResponse.body.subjectRemovalDate.startsWith('2027-02-01')).toBe(true);
    expect(caseResponse.body.companyName).toBe('Smith Holdings Ltd.');
  });

  it('skips a bad subject removal date and keeps a typed company name', async () => {
    const { ai } = fakeCpsAi([
      {
        property_number: 1,
        purchase_price: 800000,
        deposits: [],
        completion_date: null,
        subject_removal_date: 'two weeks after acceptance',
        purchaser_company: 'Other Ltd.',
      },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');
    await request(app)
      .patch(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth())
      .send({ companyName: 'Typed Holdings' });

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    expect(response.body[0].purchasePrice).toBe('800000');
    const caseResponse = await request(app)
      .get(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(caseResponse.body.subjectRemovalDate).toBeNull();
    expect(caseResponse.body.companyName).toBe('Typed Holdings');
  });

  it('keeps the existing case date when the contract has no completion date', async () => {
    const { ai } = fakeCpsAi([
      { property_number: 1, purchase_price: 800000, deposits: [], completion_date: null },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');
    await request(app)
      .patch(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth())
      .send({ completionDate: '2027-01-02' });

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    const caseResponse = await request(app)
      .get(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(caseResponse.body.completionDate.startsWith('2027-01-02')).toBe(true);
  });

  it('rejects an impossible completion date and saves nothing', async () => {
    const { ai } = fakeCpsAi([
      { property_number: 1, purchase_price: 800000, deposits: [], completion_date: '2027-02-30' },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('invalid_completion_date');
    const rows = await propertyRepository.listByCase(caseId);
    expect(rows[0].purchasePrice).toBeNull();
    const caseResponse = await request(app)
      .get(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(caseResponse.body.completionDate).toBeNull();
  });

  it('uses the earliest completion date when there are several contracts', async () => {
    const { ai } = fakeCpsAi([
      { property_number: 1, purchase_price: 800000, deposits: [], completion_date: '2027-05-01' },
      { property_number: 2, purchase_price: 600000, deposits: [], completion_date: '2027-04-01' },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');
    await seedProperty(propertyRepository, caseId, '456 Oak Avenue');

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    const caseResponse = await request(app)
      .get(`/api/v1/extract/cases/${caseId}`)
      .set('Authorization', brokerAuth());
    expect(caseResponse.body.completionDate.startsWith('2027-04-01')).toBe(true);
  });

  it('sends a PNG image to the vision model', async () => {
    const { ai, calls } = fakeCpsAi([
      { property_number: 1, purchase_price: 800000, deposits: [40000], completion_date: null },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');

    const png = await createCanvas(10, 10).encode('png');
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', png, { filename: 'cps.png', contentType: 'image/png' });

    expect(response.status).toBe(201);
    expect(calls).toEqual(['parseFile']);
  });

  it('sends a scanned page with only a signature stamp to the vision model', async () => {
    const { ai, calls } = fakeCpsAi([
      { property_number: 1, purchase_price: 800000, deposits: [40000], completion_date: null },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');

    const pdf = await createTextPdf(SIGNATURE_STAMP_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    expect(calls).toEqual(['parseFile']);
  });

  it('rejects a case with no properties', async () => {
    const { ai } = fakeCpsAi([]);
    const app = createTestApp({ ai });
    const caseId = await createCase(app, 1);
    const pdf = await createTextPdf(CPS_PDF_TEXT);

    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('no_properties');
    expect(response.body.error.message).toBe('Extract the appraisal for this case first.');
  });

  it('rejects a refinance case', async () => {
    const { ai, calls } = fakeCpsAi([]);
    const app = createTestApp({ ai });
    const caseId = await createCase(app, 1, { transactionType: 'REFINANCE' });
    const pdf = await createTextPdf(CPS_PDF_TEXT);

    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('cps_not_used_for_refinance');
    expect(calls).toEqual([]);
  });

  it('rejects a deposit bigger than the price and saves nothing', async () => {
    const { ai } = fakeCpsAi([
      { property_number: 1, purchase_price: 500000, deposits: [600000], completion_date: null },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street');

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('cps', pdf, { filename: 'cps.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('invalid_deposit');

    const rows = await propertyRepository.listByCase(caseId);
    expect(rows[0].purchasePrice).toBeNull();
    expect(rows[0].depositGiven).toBeNull();
  });

  it('rejects an upload with no files', async () => {
    const { ai } = fakeCpsAi([]);
    const app = createTestApp({ ai });
    const caseId = await createCase(app, 1);

    const response = await request(app)
      .post(`/api/v1/extract/cps?case_id=${caseId}`)
      .set('Authorization', brokerAuth());
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('no_files');
  });
});

describe('extract properties', () => {
  it('saves the valuation and keeps the purchase values on a second appraisal', async () => {
    const ai = fakeAppraisalAi([
      {
        proposed_address: '123 Main Street',
        legal_description: null,
        pid: null,
        appraised_value: 850000,
      },
    ]);
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ ai, property: propertyRepository });
    const caseId = await createCase(app, 1);
    await seedProperty(propertyRepository, caseId, '123 Main Street', 800000, 40000);

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const first = await request(app)
      .post(`/api/v1/extract/appraisal?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('appraisal', pdf, { filename: 'appraisal.pdf', contentType: 'application/pdf' });

    expect(first.status).toBe(201);
    expect(first.body[0].valuation).toBe('850000');
    expect(Number(first.body[0].purchasePrice)).toBe(800000);

    const second = await request(app)
      .post(`/api/v1/extract/appraisal?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('appraisal', pdf, { filename: 'appraisal-2.pdf', contentType: 'application/pdf' });

    expect(second.status).toBe(201);
    expect(second.body[0].valuation).toBe('850000');
    expect(Number(second.body[0].purchasePrice)).toBe(800000);
    expect(Number(second.body[0].depositGiven)).toBe(40000);
  });

  it('updates the purchase price and deposit on a property', async () => {
    const propertyRepository = new InMemoryPropertyRepository();
    const app = createTestApp({ property: propertyRepository });
    const caseId = await createCase(app, 1);
    const property = await seedProperty(propertyRepository, caseId, '123 Main Street');

    const response = await request(app)
      .patch(`/api/v1/extract/properties/${property.propertyId}`)
      .set('Authorization', brokerAuth())
      .send({ purchasePrice: 500000, depositGiven: 50000 });

    expect(response.status).toBe(200);
    expect(Number(response.body.purchasePrice)).toBe(500000);
    expect(Number(response.body.depositGiven)).toBe(50000);
  });

  it('uses TBC when the appraisal has no value', async () => {
    const ai = fakeAppraisalAi([
      {
        proposed_address: '123 Main Street',
        legal_description: null,
        pid: null,
        appraised_value: null,
      },
    ]);
    const app = createTestApp({ ai, property: new InMemoryPropertyRepository() });
    const caseId = await createCase(app, 1);

    const pdf = await createTextPdf(CPS_PDF_TEXT);
    const response = await request(app)
      .post(`/api/v1/extract/appraisal?case_id=${caseId}`)
      .set('Authorization', brokerAuth())
      .attach('appraisal', pdf, { filename: 'appraisal.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(201);
    expect(response.body[0].valuation).toBe('TBC');
  });

  it('defaults the valuation to TBC and lets it be updated', async () => {
    const app = createTestApp({ property: new InMemoryPropertyRepository() });
    const caseId = await createCase(app, 1);

    const created = await request(app)
      .post('/api/v1/extract/properties')
      .set('Authorization', brokerAuth())
      .send({ caseId, proposedAddress: '123 Main Street' });
    expect(created.status).toBe(201);
    expect(created.body.valuation).toBe('TBC');

    const url = `/api/v1/extract/properties/${created.body.propertyId}`;
    const updated = await request(app)
      .patch(url)
      .set('Authorization', brokerAuth())
      .send({ valuation: 900000 });
    expect(updated.body.valuation).toBe('900000');

    const withSymbol = await request(app)
      .patch(url)
      .set('Authorization', brokerAuth())
      .send({ valuation: '$900,000' });
    expect(withSymbol.status).toBe(400);

    const cleared = await request(app)
      .patch(url)
      .set('Authorization', brokerAuth())
      .send({ valuation: null });
    expect(cleared.body.valuation).toBe('TBC');
  });
});
