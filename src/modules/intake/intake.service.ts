import type { IntakeDecision } from '../../generated/prisma/client';
import { toPublicBorrower } from '../auth/auth.service';
import { intakeLocked } from '../borrower/borrower.errors';
import { caseNotFound } from '../extract/extract.errors';
import { intakeNotFound } from './intake.errors';
import type {
  ApprovePlan,
  CaseForApproval,
  IntakeRepository,
  IntakeRow,
} from './intake.repository';

export function toIntakeResponse(row: IntakeRow) {
  return {
    ...row,
    borrower: toPublicBorrower(row.borrower),
    case: { caseId: row.case.caseId, caseName: row.case.caseName, status: row.case.status },
  };
}

export class IntakeService {
  private repository: IntakeRepository;

  constructor(repository: IntakeRepository) {
    this.repository = repository;
  }

  async list(decision?: IntakeDecision) {
    const rows = await this.repository.list(decision);
    const result = [];
    for (const row of rows) {
      result.push(toIntakeResponse(row));
    }
    return result;
  }

  async get(caseId: string) {
    const row = await this.repository.find(caseId);
    if (!row) throw intakeNotFound();
    return toIntakeResponse(row);
  }

  async reject(caseId: string) {
    await this.findPending(caseId);
    const row = await this.repository.reject(caseId);
    return toIntakeResponse(row);
  }

  async approve(caseId: string) {
    const intake = await this.findPending(caseId);
    const caseRow = await this.repository.findCaseForApproval(caseId);
    if (!caseRow) throw caseNotFound();

    const { plan, applied } = buildApprovePlan(intake, caseRow);
    const row = await this.repository.approve(caseId, plan);
    // Later: email the borrower the link to the consent page from here.
    return { intake: toIntakeResponse(row), applied };
  }

  private async findPending(caseId: string) {
    const row = await this.repository.find(caseId);
    if (!row) throw intakeNotFound();
    if (row.decision !== 'PENDING') throw intakeLocked();
    return row;
  }
}

// Works out what to fill. Only empty values are filled, and null intake values are skipped.
function buildApprovePlan(intake: IntakeRow, caseRow: CaseForApproval) {
  const applied: string[] = [];
  const plan: ApprovePlan = {
    caseData: {},
    applicationName: null,
    newProperty: null,
    propertyId: null,
    propertyData: {},
  };

  const isPurchase = intake.transactionType === 'purchase';
  const isRefinance = intake.transactionType === 'refinance';
  const propertyValue = intake.propertyValue === null ? null : intake.propertyValue.toNumber();
  const downPayment = intake.downPayment === null ? null : intake.downPayment.toNumber();
  const additionalFunds = intake.additionalFunds === null ? 0 : intake.additionalFunds.toNumber();

  // transactionType has a default, so "empty" can't be detected: always set it.
  if (isPurchase) plan.caseData.transactionType = 'PURCHASE';
  if (isRefinance) plan.caseData.transactionType = 'REFINANCE';
  if (plan.caseData.transactionType) applied.push('case.transactionType');

  if (intake.propertyType === 'land') plan.caseData.dealType = 'LAND';
  else if (intake.propertyType) plan.caseData.dealType = 'HOUSE';
  if (plan.caseData.dealType) applied.push('case.dealType');

  if (isPurchase && caseRow.requestedLoanAmount === null) {
    if (propertyValue !== null && downPayment !== null) {
      const loan = propertyValue - downPayment - additionalFunds;
      if (loan > 0) {
        plan.caseData.requestedLoanAmount = loan;
        applied.push('case.requestedLoanAmount');
      }
    }
  }

  if (caseRow.applications.length === 0) {
    plan.applicationName =
      intake.fullName ?? intake.borrower.firstName + ' ' + intake.borrower.lastName;
    applied.push('application.name');
  }

  if (caseRow.properties.length === 0) {
    if (intake.propertyCity) {
      let address = intake.propertyCity;
      if (intake.propertyProvince) address += ', ' + intake.propertyProvince;

      let valuation = 'TBC';
      if (isRefinance && propertyValue) valuation = String(propertyValue);

      plan.newProperty = {
        proposedAddress: address,
        purchasePrice: isPurchase ? propertyValue : null,
        depositGiven: isPurchase ? downPayment : null,
        valuation,
      };
      applied.push('property.proposedAddress');
      if (plan.newProperty.purchasePrice !== null) applied.push('property.purchasePrice');
      if (plan.newProperty.depositGiven !== null) applied.push('property.depositGiven');
      if (valuation !== 'TBC') applied.push('property.valuation');
    }
  } else {
    const property = caseRow.properties[0];
    if (isPurchase && property.purchasePrice === null && propertyValue !== null) {
      plan.propertyData.purchasePrice = propertyValue;
      applied.push('property.purchasePrice');
    }
    if (isPurchase && property.depositGiven === null && downPayment !== null) {
      plan.propertyData.depositGiven = downPayment;
      applied.push('property.depositGiven');
    }
    if (isRefinance && property.valuation === 'TBC' && propertyValue !== null) {
      plan.propertyData.valuation = String(propertyValue);
      applied.push('property.valuation');
    }
    if (Object.keys(plan.propertyData).length > 0) plan.propertyId = property.propertyId;
  }

  return { plan, applied };
}
