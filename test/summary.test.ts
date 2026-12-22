import { describe, expect, it } from 'bun:test';
import request from 'supertest';

import { Prisma } from '../src/generated/prisma/client';
import type { NewApplication } from '../src/modules/extract/extract.repository';
import type { FinancialRecordView } from '../src/modules/extract/financial-record.repository';
import {
  InMemoryExtractRepository,
  InMemoryFinancialRecordRepository,
  InMemoryPropertyRepository,
  brokerAuth,
  createTestApp,
} from './helpers/test-app';

const MISSING_ID = '00000000-0000-4000-8000-000000000000';

function buildRecord(
  applicationId: string,
  applicantName: string,
  secondaryApplicants: { applicationId: string; name: string }[],
): FinancialRecordView {
  return {
    financialRecordId: Bun.randomUUIDv7(),
    applicationId,
    applicantName,
    netWorthType: 'COMBINED',
    netWorth: new Prisma.Decimal(450000),
    secondaryApplicants,
  };
}

function buildApplications(names: string[]): NewApplication[] {
  const applicants: NewApplication[] = [];
  for (const name of names) applicants.push({ name, assignmentRole: null });
  return applicants;
}

describe('executive summary', () => {
  it('rejects an invalid id and returns 404 for a missing case', async () => {
    const app = createTestApp();

    const invalid = await request(app)
      .get('/api/v1/executive-summary/not-a-uuid')
      .set('Authorization', brokerAuth());
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('invalid_id');

    const missing = await request(app)
      .get(`/api/v1/executive-summary/${MISSING_ID}`)
      .set('Authorization', brokerAuth());
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('case_not_found');
  });

  it('returns empty arrays for a case with no applicants or properties', async () => {
    const extract = new InMemoryExtractRepository();
    const app = createTestApp({ extract });
    const caseRow = await extract.createCase({ caseName: 'Smith purchase', noOfApplicant: 1 });

    const response = await request(app)
      .get(`/api/v1/executive-summary/${caseRow.caseId}`)
      .set('Authorization', brokerAuth());

    expect(response.status).toBe(200);
    expect(response.body.case.caseName).toBe('Smith purchase');
    expect(response.body.applicants).toEqual([]);
    expect(response.body.properties).toEqual([]);
  });

  it('combines the income of a primary and its secondary', async () => {
    const extract = new InMemoryExtractRepository();
    const financialRecord = new InMemoryFinancialRecordRepository();
    const app = createTestApp({ extract, financialRecord });
    const caseRow = await extract.createCase({ caseName: 'Smith purchase', noOfApplicant: 2 });
    const applications = await extract.createApplications(
      caseRow.caseId,
      buildApplications(['John Smith', 'Jane Smith']),
    );
    const primary = applications[0];
    const secondary = applications[1];

    await extract.updateAnnualIncomes([
      { applicationId: primary.applicationId, annualIncome: 90000, taxYear: 2024 },
      { applicationId: secondary.applicationId, annualIncome: 60000, taxYear: 2024 },
    ]);
    financialRecord.add(
      caseRow.caseId,
      buildRecord(primary.applicationId, primary.name, [
        { applicationId: secondary.applicationId, name: secondary.name },
      ]),
    );

    const response = await request(app)
      .get(`/api/v1/executive-summary/${caseRow.caseId}`)
      .set('Authorization', brokerAuth());

    expect(response.status).toBe(200);
    expect(response.body.case.caseName).toBe('Smith purchase');
    expect(response.body.case.noOfApplicant).toBe(2);

    const primarySummary = response.body.applicants[0];
    expect(primarySummary.role).toBe('PRIMARY');
    expect(primarySummary.primaryApplicantId).toBeNull();
    expect(primarySummary.combinedAnnualIncome).toBe('150000');
    expect(primarySummary.secondaryApplicants).toHaveLength(1);
    expect(primarySummary.secondaryApplicants[0].applicationId).toBe(secondary.applicationId);
    expect(primarySummary.financialRecord.netWorth).toBe('450000');

    const secondarySummary = response.body.applicants[1];
    expect(secondarySummary.role).toBe('SECONDARY');
    expect(secondarySummary.primaryApplicantId).toBe(primary.applicationId);
    expect(secondarySummary.combinedAnnualIncome).toBeNull();
  });

  it('uses the own income for an individual with no record', async () => {
    const extract = new InMemoryExtractRepository();
    const app = createTestApp({ extract });
    const caseRow = await extract.createCase({ caseName: 'Solo purchase', noOfApplicant: 1 });
    const applications = await extract.createApplications(
      caseRow.caseId,
      buildApplications(['Ann Lee']),
    );
    const application = applications[0];

    await extract.updateAnnualIncomes([
      { applicationId: application.applicationId, annualIncome: 75000, taxYear: 2024 },
    ]);

    const response = await request(app)
      .get(`/api/v1/executive-summary/${caseRow.caseId}`)
      .set('Authorization', brokerAuth());

    expect(response.status).toBe(200);
    expect(response.body.applicants[0].role).toBe('INDIVIDUAL');
    expect(response.body.applicants[0].assignmentRole).toBeNull();
    expect(response.body.applicants[0].financialRecord).toBeNull();
    expect(response.body.applicants[0].combinedAnnualIncome).toBe('75000');
  });

  it('includes the assignment role of each applicant', async () => {
    const extract = new InMemoryExtractRepository();
    const app = createTestApp({ extract });
    const caseRow = await extract.createCase({
      caseName: 'Assignment purchase',
      noOfApplicant: 2,
      dealType: 'HOUSE',
      purchaseType: 'ASSIGNMENT',
    });
    await extract.createApplications(caseRow.caseId, [
      { name: 'John Smith', assignmentRole: 'ASSIGNOR' },
      { name: 'Jane Doe', assignmentRole: 'ASSIGNEE' },
    ]);

    const response = await request(app)
      .get(`/api/v1/executive-summary/${caseRow.caseId}`)
      .set('Authorization', brokerAuth());

    expect(response.status).toBe(200);
    expect(response.body.applicants[0].assignmentRole).toBe('ASSIGNOR');
    expect(response.body.applicants[1].assignmentRole).toBe('ASSIGNEE');
  });

  it('skips null incomes and returns null when the whole group has none', async () => {
    const extract = new InMemoryExtractRepository();
    const financialRecord = new InMemoryFinancialRecordRepository();
    const app = createTestApp({ extract, financialRecord });

    const firstCase = await extract.createCase({ caseName: 'With income', noOfApplicant: 2 });
    const firstApplications = await extract.createApplications(
      firstCase.caseId,
      buildApplications(['Ann Lee', 'Ben Lee']),
    );
    await extract.updateAnnualIncomes([
      { applicationId: firstApplications[1].applicationId, annualIncome: 60000, taxYear: 2024 },
    ]);
    financialRecord.add(
      firstCase.caseId,
      buildRecord(firstApplications[0].applicationId, firstApplications[0].name, [
        {
          applicationId: firstApplications[1].applicationId,
          name: firstApplications[1].name,
        },
      ]),
    );

    const secondCase = await extract.createCase({ caseName: 'No income', noOfApplicant: 2 });
    const secondApplications = await extract.createApplications(
      secondCase.caseId,
      buildApplications(['Cara Wu', 'Dan Wu']),
    );
    financialRecord.add(
      secondCase.caseId,
      buildRecord(secondApplications[0].applicationId, secondApplications[0].name, [
        {
          applicationId: secondApplications[1].applicationId,
          name: secondApplications[1].name,
        },
      ]),
    );

    const firstResponse = await request(app)
      .get(`/api/v1/executive-summary/${firstCase.caseId}`)
      .set('Authorization', brokerAuth());
    expect(firstResponse.body.applicants[0].combinedAnnualIncome).toBe('60000');

    const secondResponse = await request(app)
      .get(`/api/v1/executive-summary/${secondCase.caseId}`)
      .set('Authorization', brokerAuth());
    expect(secondResponse.body.applicants[0].combinedAnnualIncome).toBeNull();
  });

  it('returns only the properties of the requested case', async () => {
    const extract = new InMemoryExtractRepository();
    const property = new InMemoryPropertyRepository();
    const app = createTestApp({ extract, property });

    const firstCase = await extract.createCase({ caseName: 'First purchase', noOfApplicant: 1 });
    await extract.createApplications(firstCase.caseId, buildApplications(['Ann Lee']));
    await property.create(firstCase.caseId, {
      proposedAddress: '123 Main Street',
      legalAddress: null,
      purchasePrice: new Prisma.Decimal(800000),
      depositGiven: new Prisma.Decimal(40000),
      valuation: 'TBC',
    });

    const secondCase = await extract.createCase({ caseName: 'Second purchase', noOfApplicant: 1 });
    await property.create(secondCase.caseId, {
      proposedAddress: '456 Oak Avenue',
      legalAddress: null,
      purchasePrice: null,
      depositGiven: null,
      valuation: 'TBC',
    });

    const response = await request(app)
      .get(`/api/v1/executive-summary/${firstCase.caseId}`)
      .set('Authorization', brokerAuth());

    expect(response.status).toBe(200);
    expect(response.body.properties).toHaveLength(1);
    expect(response.body.properties[0].proposedAddress).toBe('123 Main Street');
    expect(response.body.properties[0].purchasePrice).toBe('800000');
    expect(response.body.properties[0].caseId).toBe(firstCase.caseId);
  });

  const templates = [
    { transactionType: 'PURCHASE', isConstruction: false, template: 'PURCHASE', loan: '650000' },
    { transactionType: 'REFINANCE', isConstruction: false, template: 'REFINANCE', loan: '525000' },
    { transactionType: 'PURCHASE', isConstruction: true, template: 'CONSTRUCTION', loan: '975000' },
    {
      transactionType: 'REFINANCE',
      isConstruction: true,
      template: 'CONSTRUCTION_REFINANCE',
      loan: '975000',
    },
  ] as const;

  for (const expected of templates) {
    it(`calculates the ${expected.template} summary`, async () => {
      const extract = new InMemoryExtractRepository();
      const property = new InMemoryPropertyRepository();
      const app = createTestApp({ extract, property });
      const caseRow = await extract.createCase({
        caseName: 'Smith',
        noOfApplicant: 1,
        transactionType: expected.transactionType,
        isConstruction: expected.isConstruction,
      });
      await extract.updateCase(caseRow.caseId, { targetLtv: 65 });
      await property.create(caseRow.caseId, {
        proposedAddress: '123 Main Street',
        legalAddress: null,
        purchasePrice: new Prisma.Decimal(1_000_000),
        depositGiven: null,
        valuation: '1000000',
        asCompletedValue: new Prisma.Decimal(1_500_000),
        monthlyRent: new Prisma.Decimal(3000),
        yearBuilt: 2000,
        existingMortgages: [
          { position: 'FIRST', lender: 'RBC', balance: 125_000, staysInPlace: true },
        ],
      });
      const [application] = await extract.createApplications(
        caseRow.caseId,
        buildApplications(['John Smith']),
      );
      await extract.updateApplication(application.applicationId, {
        totalAssets: 500_000,
        totalLiabilities: 100_000,
      });

      const response = await request(app)
        .get(`/api/v1/executive-summary/${caseRow.caseId}`)
        .set('Authorization', brokerAuth());

      expect(response.status).toBe(200);
      expect(response.body.template).toBe(expected.template);
      expect(response.body.figures.loanAmount).toBe(expected.loan);
      expect(response.body.figures.loanSource).toBe('TARGET_LTV');
      expect(response.body.figures.stayingMortgages).toBe('125000');
      expect(response.body.figures.combinedYearlyRent).toBe('36000');
      expect(response.body.applicants[0].netWorth).toBe('400000');
      expect(response.body.applicants[0].netWorthSource).toBe('APPLICATION');

      const summary = response.body.properties[0];
      expect(summary.yearlyRent).toBe('36000');
      expect(summary.asCompletedExGst).toBe('1500000');
      expect(summary.loanAmount).toBe(expected.template === 'REFINANCE' ? '525000' : null);
      if (expected.isConstruction) expect(summary.age).toBe(0);
      else expect(summary.age).toBe(new Date().getFullYear() - 2000);
    });
  }

  it('gives net worth from the PNW record and none to its secondary', async () => {
    const extract = new InMemoryExtractRepository();
    const financialRecord = new InMemoryFinancialRecordRepository();
    const app = createTestApp({ extract, financialRecord });
    const caseRow = await extract.createCase({ caseName: 'Smith', noOfApplicant: 2 });
    const [primary, secondary] = await extract.createApplications(
      caseRow.caseId,
      buildApplications(['John Smith', 'Jane Smith']),
    );
    await extract.updateApplication(secondary.applicationId, {
      totalAssets: 10,
      totalLiabilities: 5,
    });
    financialRecord.add(
      caseRow.caseId,
      buildRecord(primary.applicationId, primary.name, [
        { applicationId: secondary.applicationId, name: secondary.name },
      ]),
    );

    const response = await request(app)
      .get(`/api/v1/executive-summary/${caseRow.caseId}`)
      .set('Authorization', brokerAuth());

    expect(response.body.applicants[0].netWorth).toBe('450000');
    expect(response.body.applicants[0].netWorthSource).toBe('PNW');
    expect(response.body.applicants[1].netWorth).toBeNull();
    expect(response.body.applicants[1].netWorthSource).toBeNull();
  });
});
