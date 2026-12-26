import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';

import type { AiClient } from '../src/ai/openai-client';
import type { TransactionType } from '../src/generated/prisma/client';
import { defaultRequests, extractableTypes } from '../src/modules/documents/document-types';
import {
  InMemoryDocumentRepository,
  InMemoryDocumentStorage,
  InMemoryExtractRepository,
  InMemoryPropertyRepository,
  brokerAuth,
  createTestApp,
} from './helpers/test-app';

const PDF = 'application/pdf';
const TEXT =
  'This first page of the document has enough text to be read directly by the extractor.';
const TOTALS_TEXT = 'Applicant John Smith. Total Assets 4,361,000 and Total Liabilities 1,533,000.';

async function createPdf(text = TEXT) {
  const document = await PDFDocument.create();
  const page = document.addPage();
  page.drawText(text, { x: 50, y: 700, size: 12, maxWidth: 500, lineHeight: 14 });
  return Buffer.from(await document.save());
}

const APPRAISED = {
  proposed_address: '123 Main Street',
  legal_description: null as string | null,
  pid: null as string | null,
  appraised_value: 900000 as number | null,
  as_completed_value: null as number | null,
  as_completed_includes_gst: null as boolean | null,
  land_value: null as number | null,
  appraiser: null as string | null,
  description: null as string | null,
  lot_size: null as number | null,
  lot_size_unit: null as 'SQFT' | 'ACRES' | 'SQM' | null,
  living_space: null as number | null,
  living_space_unit: null as 'SQFT' | 'SQM' | null,
  year_built: null as number | null,
  bedrooms: null as number | null,
  bathrooms: null as number | null,
};

// One fake for every extractor: the answer is chosen by the file that is sent.
function createFakeAi() {
  const answers = {
    appraisal: { ...APPRAISED },
    mortgages: [{ property_number: 1, position: 'FIRST', lender: 'RBC', balance: 400000 }],
    units: [
      { property_number: 1, tenant: 'Ann Lee', rent: 2000, period: 'MONTHLY' },
      { property_number: 1, tenant: 'Bo Chan', rent: 12000, period: 'YEARLY' },
    ],
    budget: {
      items: [{ item: 'Framing', cost: 200000 as number | null }],
      total_cost: 500000 as number | null,
    },
    projects: [{ completed: '2022', type: 'Duplex', address: '1 Oak Road', value: 1500000 }],
    totalsError: false,
    prompts: [] as string[],
  };
  const usage = { input_tokens: 1000, output_tokens: 100 };

  const methods = {
    parseText: async (model: string, system: string, prompt: string) => {
      if (!prompt.includes('Total Assets')) {
        return { data: { documents: [{ primaryBorrowerName: 'John Smith' }] }, usage };
      }
      if (system.includes('total assets and total liabilities exactly')) {
        if (answers.totalsError) throw new Error('AI is down');
        const applicant = {
          name: 'John Smith',
          total_assets: 4361000,
          total_liabilities: 1533000,
        };
        return { data: { applicants: [applicant] }, usage };
      }
      return { data: { documents: [{ primaryBorrowerName: 'John Smith' }] }, usage };
    },
    parseFile: async (
      model: string,
      system: string,
      prompt: string,
      file: { filename: string },
    ) => {
      if (file.filename === 'mortgage-statements.pdf') {
        return { data: { mortgages: answers.mortgages }, usage };
      }
      if (file.filename === 'rent-schedule.pdf') return { data: { units: answers.units }, usage };
      if (file.filename === 'construction-budget.pdf') return { data: answers.budget, usage };
      if (file.filename === 'builder-bio.pdf') {
        return { data: { projects: answers.projects }, usage };
      }
      answers.prompts.push(prompt);
      return { data: { properties: [answers.appraisal] }, usage };
    },
  };
  return { ai: methods as unknown as AiClient, answers };
}

async function setup(transactionType: TransactionType = 'REFINANCE') {
  const extract = new InMemoryExtractRepository();
  const property = new InMemoryPropertyRepository();
  const documents = new InMemoryDocumentRepository(extract);
  const storage = new InMemoryDocumentStorage();
  const fake = createFakeAi();
  const app = createTestApp({ extract, property, documents, storage, ai: fake.ai });
  const caseRow = await extract.createCase({
    caseName: 'Smith',
    noOfApplicant: 1,
    transactionType,
  });
  return { app, extract, property, storage, answers: fake.answers, caseId: caseRow.caseId };
}

type Context = Awaited<ReturnType<typeof setup>>;

function addProperty(context: Context, proposedAddress = '123 Main Street') {
  return context.property.create(context.caseId, {
    proposedAddress,
    legalAddress: null,
    purchasePrice: null,
    depositGiven: null,
    valuation: 'TBC',
  });
}

async function extractDocument(context: Context, name: string, text?: string) {
  return request(context.app)
    .post(`/api/v1/extract/${name}?case_id=${context.caseId}`)
    .set('Authorization', brokerAuth())
    .attach(name, await createPdf(text), { filename: `${name}.pdf`, contentType: PDF });
}

function patch(context: Context, path: string, body: object) {
  return request(context.app)
    .patch(`/api/v1/extract/${path}`)
    .set('Authorization', brokerAuth())
    .send(body);
}

async function upload(context: Context, type: string) {
  const path = `/api/v1/cases/${context.caseId}/documents`;
  const started = await request(context.app)
    .post(path)
    .set('Authorization', brokerAuth())
    .send({ type, filename: `${type}.pdf`, mimeType: PDF, sizeBytes: 100 });
  context.storage.put(started.body.uploadUrl, await createPdf(), PDF);
  await request(context.app)
    .post(`${path}/${started.body.documentId}/complete`)
    .set('Authorization', brokerAuth());
}

async function runPipeline(context: Context) {
  await request(context.app)
    .post(`/api/v1/cases/${context.caseId}/pipeline`)
    .set('Authorization', brokerAuth())
    .send({ mode: 'pending' });

  while (true) {
    const response = await request(context.app)
      .get(`/api/v1/cases/${context.caseId}/documents`)
      .set('Authorization', brokerAuth());
    if (!response.body.running) return response.body;
    await Bun.sleep(5);
  }
}

describe('documents per loan type', () => {
  const first = ['APPLICATION', 'CREDIT_BUREAU', 'ANNUAL_INCOME', 'NET_WORTH', 'APPRAISAL'];

  it('reads different documents for each template', () => {
    expect(extractableTypes('PURCHASE')).toEqual([
      ...first,
      'PURCHASE_CONTRACT',
      'RENT_SCHEDULE',
    ] as never);
    expect(extractableTypes('REFINANCE')).toEqual([
      ...first,
      'MORTGAGE_STATEMENT',
      'RENT_SCHEDULE',
    ] as never);
    expect(extractableTypes('CONSTRUCTION')).toEqual([
      ...first,
      'CONSTRUCTION_BUDGET',
      'BUILDER_BIO',
      'PURCHASE_CONTRACT',
    ] as never);
    expect(extractableTypes('CONSTRUCTION_REFINANCE')).toEqual([
      ...first,
      'CONSTRUCTION_BUDGET',
      'BUILDER_BIO',
      'MORTGAGE_STATEMENT',
    ] as never);
  });

  it('requests the new documents as optional, in order, before other', () => {
    const requests = defaultRequests('CONSTRUCTION_REFINANCE');

    // The broker gets the credit bureau and the appraisal: the borrower is never asked for them.
    expect(requests.map((item) => item.type)).toEqual([
      'APPLICATION',
      'ANNUAL_INCOME',
      'NET_WORTH',
      'MORTGAGE_STATEMENT',
      'CONSTRUCTION_BUDGET',
      'BUILDER_BIO',
      'OTHER',
    ] as never);
    expect(requests.filter((item) => item.required)).toHaveLength(1);
  });
});

describe('mortgage statements', () => {
  it('needs properties first', async () => {
    const context = await setup();
    const response = await extractDocument(context, 'mortgage-statements');

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('no_properties');
  });

  it('replaces the list and keeps the broker choice for the same mortgage', async () => {
    const context = await setup();
    const row = await addProperty(context);

    const first = await extractDocument(context, 'mortgage-statements');
    expect(first.status).toBe(201);
    expect(first.body[0].existingMortgages).toEqual([
      { position: 'FIRST', lender: 'RBC', balance: 400000, staysInPlace: null },
    ]);

    await patch(context, `properties/${row.propertyId}`, {
      existingMortgages: [{ position: 'FIRST', lender: 'rbc', balance: 1, staysInPlace: true }],
    });
    context.answers.mortgages.push({
      property_number: 9,
      position: 'SECOND',
      lender: 'TD',
      balance: 50000,
    });

    const second = await extractDocument(context, 'mortgage-statements');
    expect(second.body[0].existingMortgages).toEqual([
      { position: 'FIRST', lender: 'RBC', balance: 400000, staysInPlace: true },
      { position: 'SECOND', lender: 'TD', balance: 50000, staysInPlace: null },
    ]);
  });

  it('rejects a statement with no mortgage', async () => {
    const context = await setup();
    await addProperty(context);
    context.answers.mortgages = [];

    const response = await extractDocument(context, 'mortgage-statements');
    expect(response.body.error.code).toBe('no_mortgage_found');
  });

  it('rejects a mortgage that matches none of several properties', async () => {
    const context = await setup();
    await addProperty(context);
    await addProperty(context, '5 Elm Street');
    context.answers.mortgages[0].property_number = 7;

    const response = await extractDocument(context, 'mortgage-statements');
    expect(response.body.error.code).toBe('unknown_property');
  });
});

describe('rent schedule', () => {
  it('saves the monthly total and the tenants', async () => {
    const context = await setup('PURCHASE');
    await addProperty(context);

    const response = await extractDocument(context, 'rent-schedule');

    expect(response.status).toBe(201);
    expect(response.body[0].monthlyRent).toBe('3000');
    expect(response.body[0].tenant).toBe('Ann Lee, Bo Chan');
  });

  it('rejects a schedule with no rent', async () => {
    const context = await setup('PURCHASE');
    await addProperty(context);
    context.answers.units = [];

    const response = await extractDocument(context, 'rent-schedule');
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('no_rent_found');
  });
});

describe('construction documents', () => {
  it('saves the budget lines and the stated total', async () => {
    const context = await setup('PURCHASE');

    const response = await extractDocument(context, 'construction-budget');
    expect(response.status).toBe(201);
    expect(response.body.constructionCost).toBe('500000');
    expect(response.body.constructionBudget).toEqual([{ item: 'Framing', cost: 200000 }]);

    context.answers.budget = { items: [], total_cost: 700000 };
    const totalOnly = await extractDocument(context, 'construction-budget');
    expect(totalOnly.body.constructionCost).toBe('700000');
    expect(totalOnly.body.constructionBudget).toEqual([]);

    context.answers.budget = { items: [{ item: 'Roof', cost: 90000 }], total_cost: null };
    const linesOnly = await extractDocument(context, 'construction-budget');
    expect(linesOnly.body.constructionCost).toBeNull();
    const summary = await request(context.app)
      .get(`/api/v1/executive-summary/${context.caseId}`)
      .set('Authorization', brokerAuth());
    expect(summary.body.figures.totalConstructionCosts).toBe('90000');

    context.answers.budget = { items: [], total_cost: null };
    const empty = await extractDocument(context, 'construction-budget');
    expect(empty.body.error.code).toBe('no_construction_costs_found');
  });

  it('saves the builder projects', async () => {
    const context = await setup('PURCHASE');

    const response = await extractDocument(context, 'builder-bio');
    expect(response.status).toBe(201);
    expect(response.body.builderProjects).toEqual(context.answers.projects);

    context.answers.projects = [];
    const empty = await extractDocument(context, 'builder-bio');
    expect(empty.body.error.code).toBe('no_projects_found');
  });
});

describe('application totals', () => {
  it('saves total assets and liabilities', async () => {
    const context = await setup('PURCHASE');

    const response = await extractDocument(context, 'applications', TOTALS_TEXT);

    expect(response.status).toBe(201);
    expect(response.body[0].totalAssets).toBe('4361000');
    expect(response.body[0].totalLiabilities).toBe('1533000');
  });

  it('keeps the applicants when reading the totals fails', async () => {
    const context = await setup('PURCHASE');
    context.answers.totalsError = true;

    const response = await extractDocument(context, 'applications', TOTALS_TEXT);

    expect(response.status).toBe(201);
    expect(response.body[0].name).toBe('John Smith');
    expect(response.body[0].totalAssets).toBeNull();
  });
});

describe('appraisal details', () => {
  it('saves the details and keeps what a rerun does not read', async () => {
    const context = await setup();
    context.answers.appraisal = {
      ...APPRAISED,
      as_completed_value: 1050000,
      as_completed_includes_gst: true,
      lot_size: 0.5,
      lot_size_unit: 'ACRES',
      year_built: 1995,
      bathrooms: 2.5,
    };

    const first = await extractDocument(context, 'appraisal');
    expect(first.body[0].asCompletedValue).toBe('1050000');
    expect(first.body[0].lotSize).toBe('21780');
    expect(first.body[0].yearBuilt).toBe(1995);

    await patch(context, `properties/${first.body[0].propertyId}`, {
      monthlyRent: 3200,
      tenant: 'Ann Lee',
      appraiser: 'Typed By Hand',
      existingMortgages: [{ position: 'FIRST', lender: 'RBC', balance: 1, staysInPlace: true }],
    });
    context.answers.appraisal = { ...APPRAISED, appraised_value: null };

    const second = await extractDocument(context, 'appraisal');
    const row = second.body[0];
    expect(row.valuation).toBe('900000');
    expect(row.asCompletedValue).toBe('1050000');
    expect(row.asCompletedIncludesGst).toBe(true);
    expect(row.lotSize).toBe('21780');
    expect(row.bathrooms).toBe('2.5');
    expect(row.monthlyRent).toBe('3200');
    expect(row.tenant).toBe('Ann Lee');
    expect(row.appraiser).toBe('Typed By Hand');
    expect(row.existingMortgages).toHaveLength(1);
  });

  it('keeps typed values when the only property gets its full address', async () => {
    const context = await setup();
    const old = await addProperty(context, 'Vancouver, BC');
    await patch(context, `properties/${old.propertyId}`, {
      purchasePrice: 800000,
      valuation: 700000,
      monthlyRent: 3200,
      yearBuilt: 1990,
      existingMortgages: [{ position: 'FIRST', lender: 'RBC', balance: 1, staysInPlace: true }],
    });
    context.answers.appraisal = { ...APPRAISED, appraised_value: null };

    const response = await extractDocument(context, 'appraisal');
    expect(response.body).toHaveLength(1);
    const row = response.body[0];
    expect(row.proposedAddress).not.toBe('Vancouver, BC');
    expect(row.purchasePrice).toBe('800000');
    expect(row.monthlyRent).toBe('3200');
    expect(row.yearBuilt).toBe(1990);
    expect(row.existingMortgages[0].staysInPlace).toBe(true);
    // The old value was the borrower's estimate.
    expect(row.valuation).toBe('TBC');
  });

  it('drops the old GST flag when the as-completed value changes', async () => {
    const context = await setup();
    context.answers.appraisal = {
      ...APPRAISED,
      as_completed_value: 1050000,
      as_completed_includes_gst: true,
    };
    await extractDocument(context, 'appraisal');
    context.answers.appraisal = { ...APPRAISED, as_completed_value: 1100000 };

    const second = await extractDocument(context, 'appraisal');
    expect(second.body[0].asCompletedIncludesGst).toBeNull();
  });

  it('ignores a GST flag that comes without an as-completed value', async () => {
    const context = await setup();
    context.answers.appraisal = {
      ...APPRAISED,
      as_completed_value: 1050000,
      as_completed_includes_gst: true,
    };
    await extractDocument(context, 'appraisal');
    context.answers.appraisal = { ...APPRAISED, as_completed_includes_gst: false };

    const second = await extractDocument(context, 'appraisal');
    expect(second.body[0].asCompletedIncludesGst).toBe(true);
  });

  it('sends a late as-complete page even when comparable pages repeat the details', async () => {
    const context = await setup();
    const comparable = 'Comparable sale: year built, site area, living area, bedrooms, bathrooms.';
    const document = await PDFDocument.create();
    for (let number = 1; number <= 12; number++) {
      let text = comparable;
      if (number <= 3) text = TEXT;
      if (number === 12)
        text = 'The market value as if complete is stated on this page of the report.';
      document.addPage().drawText(text, { x: 50, y: 700, size: 12, maxWidth: 500 });
    }

    await request(context.app)
      .post(`/api/v1/extract/appraisal?case_id=${context.caseId}`)
      .set('Authorization', brokerAuth())
      .attach('appraisal', Buffer.from(await document.save()), {
        filename: 'long.pdf',
        contentType: PDF,
      });

    expect(context.answers.prompts[0]).toContain('(long.pdf) page 12');
    expect(context.answers.prompts[0]).not.toContain('(long.pdf) page 11');
  });
});

describe('pipeline', () => {
  it('reads statements and rent again after the appraisal replaces the property', async () => {
    const context = await setup();
    await addProperty(context, 'Surrey, BC');
    await upload(context, 'MORTGAGE_STATEMENT');
    await upload(context, 'RENT_SCHEDULE');
    await runPipeline(context);

    await upload(context, 'APPRAISAL');
    const body = await runPipeline(context);

    const rows = await context.property.listByCase(context.caseId);
    expect(rows[0].proposedAddress).toBe('123 Main Street');
    expect(rows[0].monthlyRent?.toString()).toBe('3000');
    expect(rows[0].existingMortgages).toHaveLength(1);
    for (const step of body.steps) expect(step.needsRun).toBe(false);
  });
});

describe('saving the new fields', () => {
  it('creates a construction case and clears fields with null', async () => {
    const context = await setup('PURCHASE');
    const created = await request(context.app)
      .post('/api/v1/extract/cases')
      .set('Authorization', brokerAuth())
      .send({ caseName: 'Build', noOfApplicant: 1, isConstruction: true });
    const path = `cases/${created.body.caseId}`;

    const values = {
      mortgageType: 'First mortgage',
      subjectRemovalDate: '2027-02-01',
      completionDate: '2027-03-01',
      serviceCost: 5000,
      requestedLoanAmount: 100000,
      targetLtv: 65.5,
    };
    const saved = await patch(context, path, {
      ...values,
      builderProjects: [{ completed: null, type: 'Duplex', address: null, value: null }],
    });
    expect(saved.status).toBe(200);
    expect(saved.body.isConstruction).toBe(true);
    expect(saved.body.targetLtv).toBe('65.5');
    expect(saved.body.builderProjects).toHaveLength(1);

    const nulls = Object.fromEntries(Object.keys(values).map((key) => [key, null]));
    const cleared = await patch(context, path, { ...nulls, builderProjects: [] });
    expect(cleared.status).toBe(200);
    for (const key of Object.keys(values)) expect(cleared.body[key]).toBeNull();
    expect(cleared.body.builderProjects).toEqual([]);

    const tooHigh = await patch(context, path, { targetLtv: 101 });
    expect(tooHigh.status).toBe(400);
  });

  it('clears property fields and application totals with null', async () => {
    const context = await setup();
    const row = await addProperty(context);
    const path = `properties/${row.propertyId}`;
    const values = { asCompletedValue: 10, monthlyRent: 5, yearBuilt: 2000, appraiser: 'A' };

    await patch(context, path, values);
    const cleared = await patch(context, path, {
      asCompletedValue: null,
      monthlyRent: null,
      yearBuilt: null,
      appraiser: null,
    });
    for (const key of Object.keys(values)) expect(cleared.body[key]).toBeNull();

    const [application] = await context.extract.createApplications(context.caseId, [
      { name: 'John Smith', assignmentRole: null },
    ]);
    const applicationPath = `applications/${application.applicationId}`;
    await patch(context, applicationPath, { totalAssets: 100 });
    const reset = await patch(context, applicationPath, { totalAssets: null });
    expect(reset.body.totalAssets).toBeNull();
  });
});
