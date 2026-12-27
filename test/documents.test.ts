import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';

import { aiAnswerIncomplete } from '../src/ai/ai.errors';
import type { AiClient } from '../src/ai/openai-client';
import { createApp } from '../src/app';
import { createContainer } from '../src/container';
import type { TransactionType } from '../src/generated/prisma/client';
import { STORY_FACTS_PROMPT, STORY_PROMPT } from '../src/modules/summary/deal-story-prompt';
import {
  InMemoryDocumentRepository,
  InMemoryDocumentStorage,
  InMemoryExtractRepository,
  InMemoryFinancialRecordRepository,
  InMemoryPropertyRepository,
  borrowerAuth,
  brokerAuth,
  createTestApp,
  testConfig,
} from './helpers/test-app';

const PDF = 'application/pdf';
const TEXT =
  'This first page of the document has enough text for the extractor to read it directly.';

async function createPdf() {
  const document = await PDFDocument.create();
  const page = document.addPage();
  page.drawText(TEXT, { x: 50, y: 700, size: 12, maxWidth: 500, lineHeight: 14 });
  return document.save();
}

// One fake for all extractors. Tests change the answers between runs.
function createFakeAi() {
  const answers = {
    applicants: ['John Smith'],
    address: '123 Main Street',
    income: 90000,
    incomeError: null as Error | null,
    calls: [] as string[],
    // Calls that write the deal story after an appraisal.
    storyCalls: [] as string[],
    // While set, the applications call waits for it.
    gate: null as Promise<void> | null,
  };
  const usage = { input_tokens: 0, output_tokens: 0 };

  const readApplications = async () => {
    answers.calls.push('applications');
    if (answers.gate) await answers.gate;
    const documents = answers.applicants.map((name) => ({ primaryBorrowerName: name }));
    return { data: { documents }, usage };
  };

  // An empty story, so nothing is written and the run ends as it would without one.
  const writeStory = async (system: string) => {
    answers.storyCalls.push(system);
    if (system === STORY_PROMPT) {
      const data = {
        purpose_property: '',
        purpose_people: '',
        use_of_funds: '',
        exit_strategy: '',
      };
      return { data, usage };
    }
    const data = {
      property_use: 'unknown',
      people: [],
      stated_household_income: null,
      property_facts: [],
      deal_facts: [],
      stated_exit: null,
      broker_notes: [],
    };
    return { data, usage };
  };

  const readFile = async (filename: string) => {
    if (filename === 'income-documents.pdf') {
      answers.calls.push('income');
      if (answers.incomeError) throw answers.incomeError;
      const documents = [
        {
          applicant_name: 'John Smith',
          document_type: 'T1',
          tax_year: 2025,
          total_income: answers.income,
        },
      ];
      return { data: { documents }, usage };
    }
    answers.calls.push('appraisal');
    const properties = [
      {
        proposed_address: answers.address,
        legal_description: null,
        pid: null,
        appraised_value: 500000,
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
      },
    ];
    return { data: { properties }, usage };
  };

  const methods = {
    parseText: async (model: string, system: string) => {
      if (system === STORY_FACTS_PROMPT || system === STORY_PROMPT) return writeStory(system);
      return readApplications();
    },
    parseFile: async (
      model: string,
      system: string,
      prompt: string,
      file: { filename: string },
    ) => {
      if (file.filename === 'deal-story.pdf') return writeStory(system);
      return readFile(file.filename);
    },
  };
  return { ai: methods as unknown as AiClient, answers };
}

type Setup = {
  chatCase?: boolean;
  approved?: boolean;
  transactionType?: TransactionType;
};

// A case that the chatbot made for 'test-borrower' and the broker approved.
async function setup(options: Setup = {}) {
  const extract = new InMemoryExtractRepository();
  const documents = new InMemoryDocumentRepository(extract);
  const storage = new InMemoryDocumentStorage();
  const fake = createFakeAi();
  const app = createTestApp({ extract, documents, storage, ai: fake.ai });

  const caseRow = await extract.createCase({
    caseName: 'Smith purchase',
    noOfApplicant: 1,
    transactionType: options.transactionType,
  });
  const caseId = caseRow.caseId;
  if (options.chatCase !== false) await extract.setBorrower(caseId, 'test-borrower');
  if (options.approved !== false) documents.setDecision(caseId, 'APPROVED');

  return { app, extract, documents, storage, answers: fake.answers, caseId };
}

type Context = Awaited<ReturnType<typeof setup>>;
type Role = 'borrower' | 'broker';

function documentsPath(context: Context, role: Role) {
  if (role === 'borrower') return `/api/v1/borrower/cases/${context.caseId}/documents`;
  return `/api/v1/cases/${context.caseId}/documents`;
}

function auth(role: Role) {
  if (role === 'borrower') return borrowerAuth();
  return brokerAuth();
}

function startUpload(context: Context, role: Role, type: string, sizeBytes = 100) {
  return request(context.app)
    .post(documentsPath(context, role))
    .set('Authorization', auth(role))
    .send({ type, filename: `${type}.pdf`, mimeType: PDF, sizeBytes });
}

function completeUpload(context: Context, role: Role, documentId: string) {
  return request(context.app)
    .post(`${documentsPath(context, role)}/${documentId}/complete`)
    .set('Authorization', auth(role));
}

// The three steps of the contract. Returns the document id.
async function upload(context: Context, role: Role, type: string) {
  const started = await startUpload(context, role, type);
  expect(started.status).toBe(201);
  context.storage.put(started.body.uploadUrl, await createPdf(), PDF);

  const completed = await completeUpload(context, role, started.body.documentId);
  expect(completed.status).toBe(200);
  return started.body.documentId as string;
}

function getDocuments(context: Context, role: Role = 'broker') {
  return request(context.app).get(documentsPath(context, role)).set('Authorization', auth(role));
}

function startPipeline(context: Context, mode: string, type?: string) {
  return request(context.app)
    .post(`/api/v1/cases/${context.caseId}/pipeline`)
    .set('Authorization', brokerAuth())
    .send({ mode, type });
}

async function waitForPipeline(context: Context) {
  while (true) {
    const response = await getDocuments(context);
    if (!response.body.running) return response.body;
    await Bun.sleep(5);
  }
}

async function runPipeline(context: Context, mode: string) {
  const started = await startPipeline(context, mode);
  expect(started.status).toBe(202);
  return waitForPipeline(context);
}

function findStep(body: { steps: { type: string }[] }, type: string) {
  return body.steps.find((step) => step.type === type) as {
    type: string;
    status: string | null;
    error: string | null;
    errorCode: string | null;
    needsRun: boolean;
  };
}

async function getNotifications(context: Context) {
  const response = await request(context.app)
    .get('/api/v1/notifications')
    .set('Authorization', brokerAuth());
  return response.body as { unread: number; items: { kind: string; message: string }[] };
}

function kinds(notifications: { items: { kind: string }[] }) {
  return notifications.items.map((item) => item.kind).sort();
}

describe('borrower documents', () => {
  it('returns 403 before the broker approves', async () => {
    const context = await setup({ approved: false });
    const list = await getDocuments(context, 'borrower');
    const create = await startUpload(context, 'borrower', 'CONSENT');

    expect(list.status).toBe(403);
    expect(list.body.error.code).toBe('not_approved');
    expect(create.body.error.code).toBe('not_approved');
  });

  it("returns 404 for another borrower's case", async () => {
    const context = await setup();
    const response = await request(context.app)
      .get(documentsPath(context, 'borrower'))
      .set('Authorization', borrowerAuth('someone-else'));

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('case_not_found');
  });

  it('asks for consent first, then only for requested types', async () => {
    const context = await setup();
    const early = await startUpload(context, 'borrower', 'APPLICATION');
    expect(early.body.error.code).toBe('consent_required');

    const locked = await getDocuments(context, 'borrower');
    expect(locked.body.consentUploaded).toBe(false);
    expect(locked.body.requests).toEqual([]);

    await upload(context, 'borrower', 'CONSENT');
    await request(context.app)
      .put(`/api/v1/cases/${context.caseId}/document-requests`)
      .set('Authorization', brokerAuth())
      .send({ requests: [{ type: 'APPLICATION', required: true }] });

    const unwanted = await startUpload(context, 'borrower', 'APPRAISAL');
    expect(unwanted.status).toBe(403);
    expect(unwanted.body.error.code).toBe('type_not_requested');
  });

  it('runs the full flow and notifies the broker', async () => {
    const context = await setup();
    await upload(context, 'borrower', 'CONSENT');
    await upload(context, 'borrower', 'APPLICATION');

    const list = await getDocuments(context, 'borrower');
    expect(list.body.consentUploaded).toBe(true);
    expect(list.body.consent.type).toBe('CONSENT');
    expect(list.body.documents).toHaveLength(1);
    expect(list.body.documents[0].uploadedBy).toBe('BORROWER');

    const notifications = await getNotifications(context);
    expect(notifications.unread).toBe(3);
    expect(kinds(notifications)).toEqual([
      'CONSENT_UPLOADED',
      'DOCUMENT_UPLOADED',
      'REQUIRED_DOCUMENTS_READY',
    ]);

    await request(context.app)
      .post('/api/v1/notifications/read')
      .set('Authorization', brokerAuth())
      .expect(204);
    expect((await getNotifications(context)).unread).toBe(0);
  });

  it('notifies once when complete is called twice', async () => {
    const context = await setup();
    const started = await startUpload(context, 'borrower', 'CONSENT');
    context.storage.put(started.body.uploadUrl, await createPdf(), PDF);

    const both = await Promise.all([
      completeUpload(context, 'borrower', started.body.documentId),
      completeUpload(context, 'borrower', started.body.documentId),
    ]);
    const third = await completeUpload(context, 'borrower', started.body.documentId);

    expect([both[0].status, both[1].status, third.status]).toEqual([200, 200, 200]);
    expect((await getNotifications(context)).items).toHaveLength(1);
  });

  it('returns 409 for complete without an upload', async () => {
    const context = await setup();
    const started = await startUpload(context, 'borrower', 'CONSENT');
    const response = await completeUpload(context, 'borrower', started.body.documentId);

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('upload_missing');
    expect((await getDocuments(context)).body.documents).toEqual([]);
  });

  it('rejects and removes a file with the wrong type or size', async () => {
    const context = await setup();
    const wrongType = await startUpload(context, 'borrower', 'CONSENT');
    context.storage.put(wrongType.body.uploadUrl, new Uint8Array(10), 'text/html');
    const first = await completeUpload(context, 'borrower', wrongType.body.documentId);

    const tooBig = await startUpload(context, 'borrower', 'CONSENT');
    context.storage.put(tooBig.body.uploadUrl, new Uint8Array(20 * 1024 * 1024 + 1), PDF);
    const second = await completeUpload(context, 'borrower', tooBig.body.documentId);

    expect(first.body.error.code).toBe('unsupported_file');
    expect(second.body.error.code).toBe('file_too_large');
    expect(context.storage.count()).toBe(0);
    const gone = await completeUpload(context, 'borrower', tooBig.body.documentId);
    expect(gone.status).toBe(404);
  });

  it('checks the declared type and size', async () => {
    const context = await setup();
    const tooBig = await startUpload(context, 'broker', 'OTHER', 20 * 1024 * 1024 + 1);
    const wrongType = await request(context.app)
      .post(documentsPath(context, 'broker'))
      .set('Authorization', brokerAuth())
      .send({ type: 'OTHER', filename: 'a.txt', mimeType: 'text/plain', sizeBytes: 5 });

    expect(tooBig.status).toBe(413);
    expect(wrongType.body.error.code).toBe('unsupported_file');
  });

  it('keeps the 20th document when its complete calls overlap', async () => {
    const context = await setup();
    for (let count = 0; count < 19; count++) await upload(context, 'broker', 'OTHER');
    const started = await startUpload(context, 'broker', 'OTHER');
    context.storage.put(started.body.uploadUrl, await createPdf(), PDF);

    // Hold the first call inside stat() while a second one finishes.
    const stat = context.storage.stat.bind(context.storage);
    let release = () => {};
    let held = false;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    context.storage.stat = async (objectId: string) => {
      if (!held) {
        held = true;
        await released;
      }
      return stat(objectId);
    };

    const first = completeUpload(context, 'broker', started.body.documentId).then((res) => res);
    while (!held) await Bun.sleep(5);
    const second = await completeUpload(context, 'broker', started.body.documentId);
    release();

    expect(second.status).toBe(200);
    expect((await first).status).toBe(200);
    expect((await getDocuments(context)).body.documents).toHaveLength(20);
    expect(context.storage.count()).toBe(20);
  });

  it('allows 20 documents per type', async () => {
    const context = await setup();
    for (let count = 0; count < 20; count++) await upload(context, 'broker', 'OTHER');
    const response = await startUpload(context, 'broker', 'OTHER');

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('too_many_documents');
  });
});

describe('broker documents', () => {
  it('gives the default requests and saves new ones', async () => {
    const context = await setup();
    const before = await getDocuments(context);
    expect(before.body.requestsSaved).toBe(false);
    expect(before.body.requests).toHaveLength(6);
    expect(before.body.requests[0]).toEqual({ type: 'APPLICATION', required: true });
    const asked = before.body.requests.map((item: { type: string }) => item.type);
    expect(asked).not.toContain('CREDIT_BUREAU');
    expect(asked).not.toContain('APPRAISAL');
    expect(before.body.steps).toHaveLength(7);
    expect(before.body.borrower.firstName).toBe('John');
    expect(before.body.borrower.notificationEmail).toBe('john@example.com');

    const path = `/api/v1/cases/${context.caseId}/document-requests`;
    const requests = [{ type: 'ANNUAL_INCOME', required: true }];
    const saved = await request(context.app)
      .put(path)
      .set('Authorization', brokerAuth())
      .send({ requests });
    expect(saved.body).toEqual(requests);
    const after = await getDocuments(context);
    // Other documents are always asked for, saved or not.
    expect(after.body.requests).toEqual([...requests, { type: 'OTHER', required: false }]);
    expect(after.body.requestsSaved).toBe(true);

    const consent = await request(context.app)
      .put(path)
      .set('Authorization', brokerAuth())
      .send({ requests: [{ type: 'CONSENT', required: true }] });
    expect(consent.status).toBe(400);

    // The broker adds these themselves, so they cannot be asked of the borrower.
    for (const type of ['CREDIT_BUREAU', 'APPRAISAL']) {
      const refused = await request(context.app)
        .put(path)
        .set('Authorization', brokerAuth())
        .send({ requests: [{ type, required: false }] });
      expect(refused.status).toBe(400);
    }
  });

  it('leaves the purchase contract out for a refinance', async () => {
    const context = await setup({ transactionType: 'REFINANCE' });
    const response = await getDocuments(context);

    expect(response.body.requests).toHaveLength(6);
    expect(response.body.steps).toHaveLength(7);
    const run = await startPipeline(context, 'one', 'PURCHASE_CONTRACT');
    expect(run.body.error.code).toBe('type_not_extractable');
  });

  it('moves, previews and deletes a document, but never the consent category', async () => {
    const context = await setup();
    const consentId = await upload(context, 'borrower', 'CONSENT');
    const documentId = await upload(context, 'broker', 'OTHER');
    const path = `${documentsPath(context, 'broker')}/${documentId}`;

    const moved = await request(context.app)
      .patch(path)
      .set('Authorization', brokerAuth())
      .send({ type: 'APPRAISAL' });
    expect(moved.body.type).toBe('APPRAISAL');

    const fromConsent = await request(context.app)
      .patch(`${documentsPath(context, 'broker')}/${consentId}`)
      .set('Authorization', brokerAuth())
      .send({ type: 'OTHER' });
    const uploadConsent = await startUpload(context, 'broker', 'CONSENT');
    expect(fromConsent.body.error.code).toBe('consent_locked');
    expect(uploadConsent.body.error.code).toBe('consent_locked');

    const preview = await request(context.app)
      .get(`${path}/preview`)
      .set('Authorization', brokerAuth());
    expect(preview.body.url).toContain('https://storage.test/get/cases/');
    expect(preview.body.mimeType).toBe(PDF);

    await request(context.app)
      .delete(`${documentsPath(context, 'broker')}/${consentId}`)
      .set('Authorization', brokerAuth())
      .expect(204);
    await request(context.app).delete(path).set('Authorization', brokerAuth()).expect(204);
    expect(context.storage.count()).toBe(0);
    expect((await getDocuments(context, 'borrower')).body.consentUploaded).toBe(false);
  });

  it('refuses a borrower token on broker routes', async () => {
    const context = await setup();
    const documents = await request(context.app)
      .get(documentsPath(context, 'broker'))
      .set('Authorization', borrowerAuth());
    const notifications = await request(context.app)
      .get('/api/v1/notifications')
      .set('Authorization', borrowerAuth());

    expect(documents.status).toBe(403);
    expect(notifications.status).toBe(403);
  });
});

type Field = { id?: string; label: string; required: boolean };
type SavedField = { id: string; label: string; required: boolean };

const APPLICATION_ONLY = [{ type: 'APPLICATION', required: true }];

function saveFields(context: Context, customRequests?: Field[], requests = APPLICATION_ONLY) {
  return request(context.app)
    .put(`/api/v1/cases/${context.caseId}/document-requests`)
    .set('Authorization', brokerAuth())
    .send({ requests, customRequests });
}

// Saves the fields and returns them with their ids.
async function makeFields(context: Context, fields: Field[]): Promise<SavedField[]> {
  await saveFields(context, fields).expect(200);
  return (await getDocuments(context)).body.customRequests;
}

function startFieldUpload(context: Context, role: Role, customRequestId: string, type = 'OTHER') {
  return request(context.app)
    .post(documentsPath(context, role))
    .set('Authorization', auth(role))
    .send({ type, filename: 'id.pdf', mimeType: PDF, sizeBytes: 100, customRequestId });
}

async function uploadToField(context: Context, role: Role, customRequestId: string) {
  const started = await startFieldUpload(context, role, customRequestId);
  expect(started.status).toBe(201);
  context.storage.put(started.body.uploadUrl, await createPdf(), PDF);
  await completeUpload(context, role, started.body.documentId).expect(200);
  return started.body.documentId as string;
}

const TWO_FIELDS = [
  { label: 'ID', required: true },
  { label: 'Driving licence', required: true },
];

describe('custom upload fields', () => {
  it('shows them to the borrower only after consent, in the saved order', async () => {
    const context = await setup();
    await makeFields(context, TWO_FIELDS);
    const locked = await getDocuments(context, 'borrower');
    expect(locked.body.customRequests).toEqual([]);

    await upload(context, 'borrower', 'CONSENT');
    const open = await getDocuments(context, 'borrower');
    const labels = open.body.customRequests.map((field: SavedField) => field.label);
    expect(labels).toEqual(['ID', 'Driving licence']);
    expect(open.body.requests).toContainEqual({ type: 'OTHER', required: false });
  });

  it('keeps files linked when the list is saved again', async () => {
    const context = await setup();
    await upload(context, 'borrower', 'CONSENT');
    const [id] = await makeFields(context, TWO_FIELDS);
    await uploadToField(context, 'borrower', id.id);

    const renamed = await makeFields(context, [{ id: id.id, label: 'Photo ID', required: false }]);
    expect(renamed).toEqual([{ id: id.id, label: 'Photo ID', required: false }]);
    // Left out = unchanged.
    await saveFields(context).expect(200);

    const body = (await getDocuments(context)).body;
    expect(body.customRequests).toEqual(renamed);
    expect(body.documents[1].customRequestId).toBe(id.id);
    expect(body.documents[1].type).toBe('OTHER');
  });

  it('keeps the files of a deleted field as plain Other', async () => {
    const context = await setup();
    const [id] = await makeFields(context, TWO_FIELDS);
    await uploadToField(context, 'broker', id.id);

    await makeFields(context, []);

    const documents = (await getDocuments(context)).body.documents;
    expect(documents).toHaveLength(1);
    expect(documents[0].type).toBe('OTHER');
    expect(documents[0].customRequestId).toBeNull();
  });

  it('turns a moved file into a plain Other file', async () => {
    const context = await setup();
    const [id] = await makeFields(context, TWO_FIELDS);
    const documentId = await uploadToField(context, 'broker', id.id);

    const moved = await request(context.app)
      .patch(`${documentsPath(context, 'broker')}/${documentId}`)
      .set('Authorization', brokerAuth())
      .send({ type: 'OTHER' });

    expect(moved.status).toBe(200);
    expect(moved.body.customRequestId).toBeNull();
  });

  it('a required field added later makes the case incomplete again', async () => {
    const context = await setup();
    await upload(context, 'borrower', 'CONSENT');
    await saveFields(context, []).expect(200);
    await upload(context, 'borrower', 'APPLICATION');
    const [id] = await makeFields(context, TWO_FIELDS);
    await saveFields(context, [{ ...id, required: true }]).expect(200);

    const countReady = async () => {
      const found = kinds(await getNotifications(context));
      return found.filter((kind) => kind === 'REQUIRED_DOCUMENTS_READY').length;
    };
    await upload(context, 'borrower', 'OTHER');
    expect(await countReady()).toBe(1);
    await uploadToField(context, 'borrower', id.id);
    expect(await countReady()).toBe(2);
  });

  it('counts each field and plain Other on its own', async () => {
    const context = await setup();
    await upload(context, 'borrower', 'CONSENT');
    const [id, licence] = await makeFields(context, TWO_FIELDS);
    const otherRequired = [{ type: 'OTHER', required: true }];
    await saveFields(context, [id, licence], otherRequired).expect(200);

    await uploadToField(context, 'borrower', id.id);
    expect(kinds(await getNotifications(context))).not.toContain('REQUIRED_DOCUMENTS_READY');
    await upload(context, 'borrower', 'OTHER');
    expect(kinds(await getNotifications(context))).not.toContain('REQUIRED_DOCUMENTS_READY');
    await uploadToField(context, 'borrower', licence.id);

    const notifications = await getNotifications(context);
    expect(kinds(notifications)).toContain('REQUIRED_DOCUMENTS_READY');
    const messages = notifications.items.map((item) => item.message);
    expect(messages).toContain('John Smith uploaded id.pdf (Driving licence).');
  });

  it('allows 20 files per field', async () => {
    const context = await setup();
    const [id, licence] = await makeFields(context, TWO_FIELDS);
    for (let count = 0; count < 20; count++) await uploadToField(context, 'broker', id.id);

    const full = await startFieldUpload(context, 'broker', id.id);
    expect(full.body.error.code).toBe('too_many_documents');
    await startFieldUpload(context, 'broker', licence.id).expect(201);
    await startUpload(context, 'broker', 'OTHER').expect(201);
  });

  it("rejects another case's field and changes nothing", async () => {
    const context = await setup();
    await upload(context, 'borrower', 'CONSENT');
    const [own] = await makeFields(context, [{ label: 'ID', required: true }]);
    const otherCase = await context.extract.createCase({ caseName: 'Other', noOfApplicant: 1 });
    await context.documents.replaceRequests(
      otherCase.caseId,
      [],
      [{ label: 'Secret', required: true }],
    );
    const [foreign] = await context.documents.listCustomRequests(otherCase.caseId);

    const saved = await saveFields(context, [foreign], [{ type: 'NET_WORTH', required: true }]);
    const borrower = await startFieldUpload(context, 'borrower', foreign.id);
    const broker = await startFieldUpload(context, 'broker', foreign.id);

    expect(saved.status).toBe(400);
    expect(borrower.status).toBe(403);
    expect(borrower.body.error.code).toBe('type_not_requested');
    expect(broker.status).toBe(400);
    const body = (await getDocuments(context)).body;
    expect(body.customRequests).toEqual([own]);
    expect(body.requests[0]).toEqual({ type: 'APPLICATION', required: true });
    expect(await context.documents.listCustomRequests(otherCase.caseId)).toEqual([foreign]);
  });

  it('checks the fields and their type', async () => {
    const context = await setup();
    const tooMany = [];
    for (let count = 0; count < 21; count++) {
      tooMany.push({ label: `Field ${count}`, required: false });
    }
    const repeated = [
      { label: 'ID', required: true },
      { label: ' id ', required: false },
    ];

    await saveFields(context, repeated).expect(400);
    await saveFields(context, [{ label: '  ', required: true }]).expect(400);
    await saveFields(context, [{ label: 'x'.repeat(81), required: true }]).expect(400);
    await saveFields(context, tooMany).expect(400);
    const [id] = await makeFields(context, [{ label: 'ID', required: true }]);
    await startFieldUpload(context, 'broker', id.id, 'APPLICATION').expect(400);
  });
});

describe('pipeline', () => {
  it('replaces the placeholder applicant and keeps income on a rerun', async () => {
    const context = await setup();
    await context.extract.createApplications(context.caseId, [
      { name: 'Johnny', assignmentRole: null },
    ]);
    await upload(context, 'broker', 'APPLICATION');
    await upload(context, 'broker', 'ANNUAL_INCOME');

    const first = await runPipeline(context, 'all');
    expect(findStep(first, 'APPLICATION').status).toBe('DONE');
    expect(findStep(first, 'ANNUAL_INCOME').status).toBe('DONE');

    // Only the applications are read again, with one more person.
    context.answers.applicants = ['john  smith', 'Jane Smith'];
    await startPipeline(context, 'one', 'APPLICATION');
    const second = await waitForPipeline(context);

    const applicants = await context.extract.listApplications(context.caseId);
    expect(applicants.map((row) => row.name)).toEqual(['John Smith', 'Jane Smith']);
    expect(applicants[0].annualIncome?.toNumber()).toBe(90000);
    expect((await context.extract.findCase(context.caseId))?.noOfApplicant).toBe(2);
    // A new person means the income documents have to be read again.
    expect(findStep(second, 'ANNUAL_INCOME').needsRun).toBe(true);
  });

  it('keeps the applicant count check for a case made by the broker', async () => {
    const context = await setup({ chatCase: false });
    context.answers.applicants = ['John Smith', 'Jane Smith'];
    await upload(context, 'broker', 'APPLICATION');

    const body = await runPipeline(context, 'all');
    expect(findStep(body, 'APPLICATION').error).toBe(
      'Expected 1 applicants but found 2 in the documents.',
    );
  });

  it('goes on when one step fails', async () => {
    const context = await setup();
    context.answers.incomeError = new Error('model is down');
    await upload(context, 'broker', 'APPLICATION');
    await upload(context, 'broker', 'ANNUAL_INCOME');
    await upload(context, 'broker', 'APPRAISAL');

    const body = await runPipeline(context, 'pending');
    expect(findStep(body, 'ANNUAL_INCOME').status).toBe('FAILED');
    expect(findStep(body, 'ANNUAL_INCOME').error).toBe(
      'An unexpected error stopped this step. The details are in the server log.',
    );
    expect(findStep(body, 'ANNUAL_INCOME').errorCode).toBe('unexpected_error');
    expect(findStep(body, 'APPRAISAL').errorCode).toBeNull();
    expect(findStep(body, 'APPRAISAL').status).toBe('DONE');

    const notifications = await getNotifications(context);
    expect(notifications.items[0].message).toBe('Smith purchase: 2 read, 1 failed.');
  });

  it('saves the code of an AI error and clears it on the next run', async () => {
    const context = await setup();
    context.answers.incomeError = aiAnswerIncomplete();
    await upload(context, 'broker', 'APPLICATION');
    await upload(context, 'broker', 'ANNUAL_INCOME');

    const failed = findStep(await runPipeline(context, 'pending'), 'ANNUAL_INCOME');
    expect(failed.errorCode).toBe('ai_answer_incomplete');
    expect(failed.error).toBe('The AI stopped before it finished reading the document.');

    context.answers.incomeError = null;
    const done = findStep(await runPipeline(context, 'pending'), 'ANNUAL_INCOME');
    expect(done.status).toBe('DONE');
    expect(done.error).toBeNull();
    expect(done.errorCode).toBeNull();
  });

  it('saves the code of a failed document check', async () => {
    // On a chatbot case the documents decide the number of applicants, so this one is not.
    const context = await setup({ chatCase: false });
    context.answers.applicants = ['John Smith', 'Jane Smith'];
    await upload(context, 'broker', 'APPLICATION');

    const step = findStep(await runPipeline(context, 'pending'), 'APPLICATION');
    expect(step.errorCode).toBe('applicant_count_mismatch');
    expect(step.error).toBe('Expected 1 applicants but found 2 in the documents.');
  });

  it('names the file that storage cannot load', async () => {
    const context = await setup();
    await upload(context, 'broker', 'APPLICATION');
    context.storage.read = async () => {
      throw new Error('bucket is gone');
    };

    const step = findStep(await runPipeline(context, 'pending'), 'APPLICATION');
    expect(step.errorCode).toBe('file_not_loaded');
    expect(step.error).toBe('"APPLICATION.pdf" could not be loaded from storage.');
  });

  it('reads only what is new in pending mode', async () => {
    const context = await setup();
    await upload(context, 'broker', 'APPLICATION');
    await runPipeline(context, 'pending');

    const nothing = await startPipeline(context, 'pending');
    expect(nothing.body.error.code).toBe('nothing_to_run');

    context.answers.calls.length = 0;
    await upload(context, 'broker', 'APPRAISAL');
    await runPipeline(context, 'pending');
    expect(context.answers.calls).toEqual(['appraisal']);
  });

  it('asks for a run again after a move', async () => {
    const context = await setup();
    const documentId = await upload(context, 'broker', 'APPLICATION');
    await upload(context, 'broker', 'APPLICATION');
    await runPipeline(context, 'all');

    await request(context.app)
      .patch(`${documentsPath(context, 'broker')}/${documentId}`)
      .set('Authorization', brokerAuth())
      .send({ type: 'APPRAISAL' });

    const body = (await getDocuments(context)).body;
    expect(findStep(body, 'APPLICATION').needsRun).toBe(true);
    expect(findStep(body, 'APPRAISAL').needsRun).toBe(true);
  });

  it('reads the contract again when the appraisal changes the property', async () => {
    const context = await setup();
    await upload(context, 'broker', 'APPRAISAL');
    await context.documents.saveStep({
      caseId: context.caseId,
      type: 'PURCHASE_CONTRACT',
      status: 'DONE',
      error: null,
      errorCode: null,
      documentIds: [],
      startedAt: new Date(),
      finishedAt: new Date(),
    });

    const body = await runPipeline(context, 'all');
    expect(findStep(body, 'PURCHASE_CONTRACT').status).toBeNull();
  });

  it('returns 409 when there is nothing to read', async () => {
    const context = await setup();
    await upload(context, 'broker', 'OTHER');
    const response = await startPipeline(context, 'all');

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('nothing_to_run');
    expect((await getDocuments(context)).body.running).toBe(false);
  });

  it('blocks a second run and changes while running', async () => {
    const context = await setup();
    const documentId = await upload(context, 'broker', 'APPLICATION');
    let release = () => {};
    context.answers.gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await startPipeline(context, 'all').expect(202);
    const second = await startPipeline(context, 'all');
    const path = `${documentsPath(context, 'broker')}/${documentId}`;
    const remove = await request(context.app).delete(path).set('Authorization', brokerAuth());
    const removeCase = await request(context.app)
      .delete(`/api/v1/extract/cases/${context.caseId}`)
      .set('Authorization', brokerAuth());

    expect(second.body.error.code).toBe('pipeline_running');
    expect(remove.body.error.code).toBe('pipeline_running');
    expect(removeCase.body.error.code).toBe('pipeline_running');

    release();
    await waitForPipeline(context);
    await request(context.app)
      .delete(`/api/v1/extract/cases/${context.caseId}`)
      .set('Authorization', brokerAuth())
      .expect(204);
    expect(context.storage.count()).toBe(0);
  });
});

describe('deleting a case', () => {
  it('answers before the stored files are deleted, then deletes them', async () => {
    const context = await setup();
    await upload(context, 'broker', 'OTHER');
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deleteNow = context.storage.delete.bind(context.storage);
    context.storage.delete = async (objectId: string) => {
      await gate;
      await deleteNow(objectId);
    };

    await request(context.app)
      .delete(`/api/v1/extract/cases/${context.caseId}`)
      .set('Authorization', brokerAuth())
      .expect(204);
    expect(context.storage.count()).toBe(1);

    release();
    await Bun.sleep(0);
    expect(context.storage.count()).toBe(0);
  });
});

describe('without storage', () => {
  it('starts and answers 503 on upload', async () => {
    const extract = new InMemoryExtractRepository();
    const container = createContainer(testConfig, {
      extract,
      financialRecord: new InMemoryFinancialRecordRepository(),
      property: new InMemoryPropertyRepository(),
      documents: new InMemoryDocumentRepository(extract),
    });
    const caseRow = await extract.createCase({ caseName: 'x', noOfApplicant: 1 });

    const response = await request(createApp(container))
      .post(`/api/v1/cases/${caseRow.caseId}/documents`)
      .set('Authorization', brokerAuth())
      .send({ type: 'OTHER', filename: 'a.pdf', mimeType: PDF, sizeBytes: 5 });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('storage_unavailable');
  });
});
