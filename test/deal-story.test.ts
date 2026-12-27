import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';

import { aiAnswerIncomplete } from '../src/ai/ai.errors';
import type { AiClient } from '../src/ai/openai-client';
import { type CaseIntake, type DocumentType, Prisma } from '../src/generated/prisma/client';
import { creditWords, timingText } from '../src/modules/summary/deal-story-facts';
import { STORY_FACTS_PROMPT, STORY_PROMPT } from '../src/modules/summary/deal-story-prompt';
import {
  InMemoryDocumentRepository,
  InMemoryDocumentStorage,
  InMemoryExtractRepository,
  InMemoryPropertyRepository,
  borrowerAuth,
  brokerAuth,
  createTestApp,
} from './helpers/test-app';

const PDF = 'application/pdf';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';
const TEXT =
  'This first page of the document has enough text for the extractor to read it directly.';

async function createPdf() {
  const document = await PDFDocument.create();
  const page = document.addPage();
  page.drawText(TEXT, { x: 50, y: 700, size: 12, maxWidth: 500, lineHeight: 14 });
  return document.save();
}

// Answers the appraisal and both story calls. Tests change the answers.
function createFakeAi() {
  const answers = {
    written: {
      purpose_property: 'A first mortgage to buy a new townhouse.',
      purpose_people: 'The clients are Alex Roe and Sam Roe.',
      use_of_funds: 'To complete the purchase.',
      exit_strategy: 'Refinance once rented.',
    },
    storyError: null as Error | null,
    // While set, the first story call waits for it.
    gate: null as Promise<void> | null,
    // What was sent, by step.
    factsCalls: [] as { method: string; prompt: string }[],
    lenderTexts: [] as string[],
  };
  const usage = { input_tokens: 1000, output_tokens: 100 };

  const sortFacts = async (method: string, prompt: string) => {
    answers.factsCalls.push({ method, prompt });
    if (answers.gate) await answers.gate;
    if (answers.storyError) throw answers.storyError;
    const data = {
      property_use: 'investment',
      people: [{ name: 'alex  roe', relationship: 'parent of Sam Roe', work: 'welder' }],
      stated_household_income: 180000,
      property_facts: ['Three bedrooms'],
      deal_facts: ['Seller credit of $5,000'],
      stated_exit: null,
      broker_notes: ['Income differs from the tax returns.'],
    };
    return { data, usage };
  };

  const readAppraisal = async () => {
    const property = {
      proposed_address: '123 Main Street',
      legal_description: null,
      pid: null,
      appraised_value: 500000,
      as_completed_value: null,
      as_completed_includes_gst: null,
      land_value: null,
      appraiser: 'Acme Appraisals',
      description: null,
      lot_size: null,
      lot_size_unit: null,
      living_space: null,
      living_space_unit: null,
      year_built: null,
      bedrooms: null,
      bathrooms: null,
    };
    return { data: { properties: [property] }, usage };
  };

  const methods = {
    parseText: async (model: string, system: string, text: string) => {
      if (system === STORY_FACTS_PROMPT) return sortFacts('parseText', text);
      if (system === STORY_PROMPT) {
        answers.lenderTexts.push(text);
        return { data: answers.written, usage };
      }
      return { data: { documents: [{ primaryBorrowerName: 'Alex Roe' }] }, usage };
    },
    parseFile: async (
      model: string,
      system: string,
      prompt: string,
      file: { filename: string },
    ) => {
      if (file.filename === 'deal-story.pdf') return sortFacts('parseFile', prompt);
      return readAppraisal();
    },
  };
  return { ai: methods as unknown as AiClient, answers };
}

async function setup() {
  const extract = new InMemoryExtractRepository();
  const property = new InMemoryPropertyRepository();
  const documents = new InMemoryDocumentRepository(extract);
  const storage = new InMemoryDocumentStorage();
  const fake = createFakeAi();
  const app = createTestApp({ extract, property, documents, storage, ai: fake.ai });
  const caseRow = await extract.createCase({ caseName: 'Roe purchase', noOfApplicant: 1 });
  const caseId = caseRow.caseId;

  return { app, extract, property, documents, storage, answers: fake.answers, caseRow, caseId };
}

type Context = Awaited<ReturnType<typeof setup>>;

function addProperty(context: Context, appraiser: string | null = 'Acme Appraisals') {
  return context.property.create(context.caseId, {
    proposedAddress: '123 Main Street',
    legalAddress: null,
    purchasePrice: new Prisma.Decimal(480000),
    depositGiven: null,
    valuation: '500000',
    appraiser,
  });
}

async function addDocument(context: Context, type: DocumentType) {
  const documentId = Bun.randomUUIDv7();
  const objectId = `cases/${context.caseId}/${documentId}`;
  await context.documents.createDocument({
    documentId,
    caseId: context.caseId,
    type,
    objectId,
    filename: `${type}.pdf`,
    mimeType: PDF,
    sizeBytes: 100,
    uploadedBy: 'BROKER',
  });
  await context.documents.markUploaded(documentId, 100, PDF);
  await context.storage.write(objectId, await createPdf(), PDF);
}

function writeStory(context: Context, auth = brokerAuth()) {
  return request(context.app)
    .post(`/api/v1/executive-summary/${context.caseId}/deal-story`)
    .set('Authorization', auth);
}

function startPipeline(context: Context) {
  return request(context.app)
    .post(`/api/v1/cases/${context.caseId}/pipeline`)
    .set('Authorization', brokerAuth())
    .send({ mode: 'all' });
}

// Runs the pipeline to its end and returns the finish message and the steps.
async function runPipeline(context: Context) {
  await startPipeline(context).expect(202);
  while (true) {
    const response = await request(context.app)
      .get(`/api/v1/cases/${context.caseId}/documents`)
      .set('Authorization', brokerAuth());
    if (!response.body.running) {
      const notifications = await context.documents.listNotifications(1);
      return { message: notifications[0].message, steps: response.body.steps };
    }
    await Bun.sleep(5);
  }
}

// A gate for the first story call, and the function that opens it.
function holdAi(context: Context) {
  let release = () => {};
  context.answers.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return release;
}

async function waitForStoryCall(context: Context) {
  while (context.answers.factsCalls.length === 0) await Bun.sleep(5);
}

describe('deal story after a pipeline run', () => {
  it('fills the blank fields and keeps a filled one', async () => {
    const context = await setup();
    await context.extract.updateCase(context.caseId, { useOfFunds: 'Typed by the broker.' });
    await addDocument(context, 'APPRAISAL');

    const { message } = await runPipeline(context);
    const caseRow = await context.extract.findCase(context.caseId);

    expect(caseRow?.purpose).toBe(
      'A first mortgage to buy a new townhouse.\n\nThe clients are Alex Roe and Sam Roe.' +
        '\n\nThe appraisal was completed by Acme Appraisals.',
    );
    expect(caseRow?.useOfFunds).toBe('Typed by the broker.');
    expect(caseRow?.exitStrategy).toBe('Refinance once rented.');
    expect(message).toBe(
      'Roe purchase: 1 read, 0 failed. Purpose and exit strategy written.' +
        ' Check: Income differs from the tax returns.',
    );
    expect(context.answers.factsCalls[0].method).toBe('parseFile');
    expect(context.answers.factsCalls[0].prompt).toContain('APPRAISAL.pdf');
  });

  it('does not write without an appraisal', async () => {
    const context = await setup();
    await addProperty(context);
    await addDocument(context, 'APPLICATION');

    const { message } = await runPipeline(context);

    expect(message).toBe('Roe purchase: 1 read, 0 failed.');
    expect(context.answers.factsCalls).toEqual([]);
  });

  it('leaves the run as it was when the story fails', async () => {
    const context = await setup();
    context.answers.storyError = aiAnswerIncomplete();
    await addDocument(context, 'APPRAISAL');

    const { message, steps } = await runPipeline(context);

    expect(message).toBe('Roe purchase: 1 read, 0 failed.');
    const step = steps.find((row: { type: string }) => row.type === 'APPRAISAL');
    expect(step.status).toBe('DONE');
    expect((await context.extract.findCase(context.caseId))?.purpose).toBeNull();
  });
});

describe('POST /executive-summary/:caseId/deal-story', () => {
  it('writes the story and keeps weak credit and chat doubts from the writer', async () => {
    const context = await setup();
    await addProperty(context);
    const applicants = await context.extract.createApplications(context.caseId, [
      { name: 'Alex Roe', assignmentRole: null },
    ]);
    const applicationId = applicants[0].applicationId;
    await context.extract.updateCreditScores([{ applicationId, creditScore: 584 }]);
    await context.extract.updateAnnualIncomes([
      { applicationId, annualIncome: 41234, taxYear: 2025 },
    ]);
    context.documents.setIntake(context.caseId, {
      bankFeedback: 'Declined for arrears',
      email: 'alex@example.com',
      phone: '604-555-0100',
    } as CaseIntake);

    const response = await writeStory(context);

    expect(response.status).toBe(200);
    expect(response.body.case.exitStrategy).toBe('Refinance once rented.');
    expect(response.body.brokerNotes).toEqual([
      'Credit left out of the text: Alex Roe (584). Disclose it to the lender.',
      'Income differs from the tax returns.',
    ]);

    const stored = context.answers.factsCalls[0];
    expect(stored.method).toBe('parseText');
    expect(stored.prompt).toContain('584');
    expect(stored.prompt).toContain('Declined for arrears');
    expect(stored.prompt).not.toContain('alex@example.com');
    expect(stored.prompt).not.toContain('604-555-0100');

    const lender = context.answers.lenderTexts[0];
    expect(lender).toContain('Work: welder');
    expect(lender).toContain('Appraised value: 500000');
    expect(lender).toContain('Household income per year: 180000');
    expect(lender).not.toContain('584');
    expect(lender).not.toContain('Credit');
    expect(lender).not.toContain('41234');
    expect(lender).not.toContain('arrears');
    expect((await context.extract.findCase(context.caseId))?.aiCost.toNumber()).toBeGreaterThan(0);
  });

  it("does not call the borrower's own estimate an appraised value", async () => {
    const context = await setup();
    await addProperty(context, null);
    context.documents.setIntake(context.caseId, {
      propertyValue: new Prisma.Decimal(500000),
    } as CaseIntake);

    await writeStory(context).expect(200);

    expect(context.answers.lenderTexts[0]).not.toContain('Appraised value');
    const stored = context.answers.factsCalls[0].prompt;
    expect(stored).not.toContain('Combined appraised value');
    expect(stored).toContain("Value (the borrower's own estimate, not appraised): 500000");
  });

  it('keeps text typed while the AI runs', async () => {
    const context = await setup();
    await addProperty(context);
    const release = holdAi(context);
    const first = writeStory(context).then((response) => response);
    await waitForStoryCall(context);

    await context.extract.updateCase(context.caseId, { purpose: 'Typed meanwhile.' });
    release();
    const response = await first;

    expect(response.body.case.purpose).toBe('Typed meanwhile.');
    expect(response.body.case.useOfFunds).toBe('To complete the purchase.');
  });

  it('allows one writer or run at a time', async () => {
    const context = await setup();
    await addProperty(context);
    await addDocument(context, 'APPRAISAL');
    const release = holdAi(context);
    const first = writeStory(context).then((response) => response);
    await waitForStoryCall(context);

    const second = await writeStory(context);
    const run = await startPipeline(context);
    release();

    expect(second.body.error.code).toBe('pipeline_running');
    expect(run.body.error.code).toBe('pipeline_running');
    expect((await first).status).toBe(200);
  });

  it('writes from the stored facts when the documents cannot be loaded', async () => {
    const context = await setup();
    await addProperty(context);
    await addDocument(context, 'APPRAISAL');
    context.storage.read = async () => {
      throw new Error('bucket is gone');
    };

    const response = await writeStory(context);

    expect(response.status).toBe(200);
    expect(response.body.brokerNotes[0]).toBe('The documents could not be read for this text.');
    expect(context.answers.factsCalls[0].method).toBe('parseText');
  });

  it('returns the error of the AI call', async () => {
    const context = await setup();
    await addProperty(context);
    await addDocument(context, 'APPRAISAL');
    context.answers.storyError = aiAnswerIncomplete();

    const response = await writeStory(context);

    expect(response.status).toBe(502);
    expect(response.body.error.code).toBe('ai_answer_incomplete');
  });

  it('refuses when there is nothing to do or nothing to write from', async () => {
    const context = await setup();
    const noProperties = await writeStory(context);
    await addProperty(context);
    context.answers.written = {
      purpose_property: ' ',
      purpose_people: '',
      use_of_funds: '',
      exit_strategy: '',
    };
    const empty = await writeStory(context);
    await context.extract.updateCase(context.caseId, {
      purpose: 'a',
      useOfFunds: 'b',
      exitStrategy: 'c',
    });
    const exists = await writeStory(context);

    expect(noProperties.status).toBe(409);
    expect(noProperties.body.error.code).toBe('no_properties');
    expect(empty.status).toBe(422);
    expect(empty.body.error.code).toBe('story_empty');
    expect(exists.status).toBe(409);
    expect(exists.body.error.code).toBe('story_exists');
  });

  it('returns 404, 401 and 403', async () => {
    const context = await setup();
    const missing = await request(context.app)
      .post(`/api/v1/executive-summary/${MISSING_ID}/deal-story`)
      .set('Authorization', brokerAuth());
    const anonymous = await request(context.app).post(
      `/api/v1/executive-summary/${context.caseId}/deal-story`,
    );
    const borrower = await writeStory(context, borrowerAuth());

    expect(missing.body.error.code).toBe('case_not_found');
    expect(anonymous.status).toBe(401);
    expect(borrower.status).toBe(403);
  });
});

describe('deal story words', () => {
  it('names only good credit', () => {
    expect(creditWords(760)).toBe('excellent');
    expect(creditWords(725)).toBe('very good');
    expect(creditWords(660)).toBe('good');
    expect(creditWords(659)).toBeNull();
  });

  it('marks a close closing as a rush', () => {
    const today = new Date('2022-05-01T23:00:00Z');
    const closing = (day: string) => timingText(new Date(`${day}T00:00:00Z`), [], today);

    expect(closing('2022-05-01')).toBe('Rush: Closing is on May 1, 2022.');
    expect(closing('2022-05-22')).toBe('Rush: Closing is on May 22, 2022.');
    expect(closing('2022-05-23')).toBe('Closing is on May 23, 2022.');
    expect(closing('2022-07-15')).toBe('Closing is on July 15, 2022.');
    expect(closing('2022-04-30')).toBe('');
    expect(timingText(null, ['Acme Inc.'], today)).toBe('The appraisal was completed by Acme Inc.');
  });
});
