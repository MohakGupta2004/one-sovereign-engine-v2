import type { IntakeDecision } from '../../generated/prisma/client';
import { toPublicBorrower } from '../auth/auth.service';
import { intakeLocked } from '../borrower/borrower.errors';
import { intakeNotFound } from './intake.errors';
import type { ApprovePlan, IntakeRepository, IntakeRow } from './intake.repository';

export function toIntakeResponse(row: IntakeRow) {
  let caseSummary = null;
  if (row.case) {
    caseSummary = {
      caseId: row.case.caseId,
      caseName: row.case.caseName,
      status: row.case.status,
    };
  }
  return { ...row, borrower: toPublicBorrower(row.borrower), case: caseSummary };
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

  async get(intakeId: string) {
    const row = await this.repository.find(intakeId);
    if (!row) throw intakeNotFound();
    return toIntakeResponse(row);
  }

  async reject(intakeId: string) {
    await this.findPending(intakeId);
    const row = await this.repository.reject(intakeId);
    return toIntakeResponse(row);
  }

  // The case is made here, and only here.
  async approve(intakeId: string) {
    const intake = await this.findPending(intakeId);
    const { plan, applied } = buildApprovePlan(intake);
    const row = await this.repository.approve(intakeId, plan);
    // Later: email the borrower the link to the consent page from here.
    return { intake: toIntakeResponse(row), applied };
  }

  private async findPending(intakeId: string) {
    const row = await this.repository.find(intakeId);
    if (!row) throw intakeNotFound();
    if (row.decision !== 'PENDING') throw intakeLocked();
    return row;
  }
}

// Works out what the new case starts with. Null intake values are skipped.
export function buildApprovePlan(intake: IntakeRow) {
  const applied: string[] = [];
  const isPurchase = intake.transactionType === 'purchase';
  const isRefinance = intake.transactionType === 'refinance';
  const propertyValue = intake.propertyValue === null ? null : intake.propertyValue.toNumber();
  const downPayment = intake.downPayment === null ? null : intake.downPayment.toNumber();
  const additionalFunds = intake.additionalFunds === null ? 0 : intake.additionalFunds.toNumber();

  const plan: ApprovePlan = {
    caseData: {},
    applicationName: intake.fullName ?? intake.borrower.firstName + ' ' + intake.borrower.lastName,
    newProperty: null,
  };
  applied.push('application.name');

  if (isPurchase) plan.caseData.transactionType = 'PURCHASE';
  if (isRefinance) plan.caseData.transactionType = 'REFINANCE';
  if (plan.caseData.transactionType) applied.push('case.transactionType');

  if (intake.propertyType === 'land') plan.caseData.dealType = 'LAND';
  else if (intake.propertyType) plan.caseData.dealType = 'HOUSE';
  if (plan.caseData.dealType) applied.push('case.dealType');

  if (isPurchase && propertyValue !== null && downPayment !== null) {
    const loan = propertyValue - downPayment - additionalFunds;
    if (loan > 0) {
      plan.caseData.requestedLoanAmount = loan;
      applied.push('case.requestedLoanAmount');
    }
  }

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

  return { plan, applied };
}
