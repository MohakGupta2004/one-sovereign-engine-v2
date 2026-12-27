import { AppError } from '../../errors/app-error';
import type { IntakeDecision } from '../../generated/prisma/client';
import type { Logger } from '../../logger';
import { emailUnavailable } from '../../mail/mail.errors';
import type { Mailer } from '../../mail/mailer';
import { toPublicBorrower } from '../auth/auth.service';
import { intakeLocked } from '../borrower/borrower.errors';
import { notificationEmailOf } from '../borrower/notification-email';
import { buildConsentEmail, consentLink } from './consent-email';
import { intakeNotFound, noCaseYet } from './intake.errors';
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
  private mailer: Mailer | null;
  private borrowerAppUrl: string;
  private logger: Logger;

  // mailer is null when email is not set up: approving still works, and sending answers 503.
  constructor(
    repository: IntakeRepository,
    mailer: Mailer | null,
    borrowerAppUrl: string,
    logger: Logger,
  ) {
    this.repository = repository;
    this.mailer = mailer;
    this.borrowerAppUrl = borrowerAppUrl;
    this.logger = logger;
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

  // The case is made here, and only here. The borrower is then emailed the consent link.
  async approve(intakeId: string) {
    const intake = await this.findPending(intakeId);
    const { plan, applied } = buildApprovePlan(intake);
    const row = await this.repository.approve(intakeId, plan);

    // The case is already made, so a failed send is only reported. The broker can send it again.
    let emailError: string | null = null;
    try {
      await this.emailConsentLink(intakeId);
    } catch (failure) {
      emailError = 'The email could not be sent.';
      if (failure instanceof AppError) emailError = failure.message;
      this.logger.error(
        { err: failure, intakeId },
        'could not email the consent link after approval',
      );
    }

    // Read again, so the answer shows the send that was just saved.
    const saved = await this.repository.find(intakeId);
    return { intake: toIntakeResponse(saved ?? row), applied, emailError };
  }

  // Emails the borrower the link to sign the consent and upload documents. The address and the
  // link come from the stored request, never from the caller, so this cannot mail anyone else.
  async emailConsentLink(intakeId: string) {
    const row = await this.repository.find(intakeId);
    if (!row) throw intakeNotFound();
    if (!row.case) throw noCaseYet(row.decision);
    if (!this.mailer) throw emailUnavailable();

    const to = notificationEmailOf(row.borrower);
    const link = consentLink(this.borrowerAppUrl, row.case.caseId);
    const sent = await this.mailer.send(buildConsentEmail(row, to, link));
    // Saved only after Resend accepts it, so a failed send is never shown as sent.
    const saved = await this.repository.recordConsentEmail(intakeId, to, new Date());
    return {
      sentTo: to,
      sentAt: saved.consentEmailedAt?.toISOString() ?? new Date().toISOString(),
      sentCount: saved.consentEmailCount,
      link,
      emailId: sent.id,
    };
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
