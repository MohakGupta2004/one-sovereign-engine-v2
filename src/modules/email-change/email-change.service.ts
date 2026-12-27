import { AppError } from '../../errors/app-error';
import type { IntakeDecision } from '../../generated/prisma/client';
import type { Logger } from '../../logger';
import { toPublicBorrower } from '../auth/auth.service';
import { notificationEmailOf } from '../borrower/notification-email';
import type { IntakeService } from '../intake/intake.service';
import { emailChangeLocked, emailChangeNotFound, emailUnchanged } from './email-change.errors';
import type { EmailChangeRepository, EmailChangeRow } from './email-change.repository';

const MAX_ERROR_LENGTH = 300;

// The consent link sent to one approved case after an accept. error null = sent.
type EmailResult = { intakeId: string; caseName: string; sentTo: string; error: string | null };

function toEmailChangeResponse(row: EmailChangeRow) {
  return {
    emailChangeId: row.emailChangeId,
    borrowerId: row.borrowerId,
    oldEmail: row.oldEmail,
    newEmail: row.newEmail,
    decision: row.decision,
    decidedAt: row.decidedAt,
    createdAt: row.createdAt,
    borrower: toPublicBorrower(row.borrower),
  };
}

export class EmailChangeService {
  private repository: EmailChangeRepository;
  private intakeService: IntakeService;
  private logger: Logger;

  constructor(repository: EmailChangeRepository, intakeService: IntakeService, logger: Logger) {
    this.repository = repository;
    this.intakeService = intakeService;
    this.logger = logger;
  }

  // Only asks: nothing changes until a broker accepts, and no case is made.
  async create(borrowerId: string, newEmail: string) {
    const borrower = await this.repository.findBorrower(borrowerId);
    if (!borrower) throw new AppError(401, 'unauthorized', 'Sign in to continue.');
    const oldEmail = notificationEmailOf(borrower);
    if (oldEmail.toLowerCase() === newEmail) throw emailUnchanged();

    const name = `${borrower.firstName} ${borrower.lastName}`;
    const message = `${name} asked to change their notification email from ${oldEmail} to ${newEmail}.`;
    const { request, created } = await this.repository.create({
      borrowerId,
      oldEmail,
      newEmail,
      message,
    });
    return {
      emailChangeId: request.emailChangeId,
      oldEmail: request.oldEmail,
      newEmail: request.newEmail,
      decision: request.decision,
      created,
    };
  }

  async list(decision?: IntakeDecision) {
    const rows = await this.repository.list(decision);
    const result = [];
    for (const row of rows) {
      result.push(toEmailChangeResponse(row));
    }
    return result;
  }

  async accept(emailChangeId: string) {
    await this.requirePending(emailChangeId);
    const row = await this.repository.accept(emailChangeId);
    const emails = await this.emailConsentLinks(row.borrowerId, row.newEmail);
    return { emailChange: toEmailChangeResponse(row), emails };
  }

  async reject(emailChangeId: string) {
    await this.requirePending(emailChangeId);
    const row = await this.repository.reject(emailChangeId);
    return toEmailChangeResponse(row);
  }

  private async requirePending(emailChangeId: string) {
    const row = await this.repository.find(emailChangeId);
    if (!row) throw emailChangeNotFound();
    if (row.decision !== 'PENDING') throw emailChangeLocked();
  }

  // Sends the consent link of every approved, still open case to the new address. The change is
  // already saved, so a failed send is only reported.
  private async emailConsentLinks(borrowerId: string, newEmail: string) {
    const intakes = await this.repository.listApprovedIntakes(borrowerId);
    const results: EmailResult[] = [];
    for (const intake of intakes) {
      if (!intake.case || intake.case.status !== 'OPEN') continue;
      const result: EmailResult = {
        intakeId: intake.intakeId,
        caseName: intake.case.caseName,
        sentTo: newEmail,
        error: null,
      };
      try {
        const sent = await this.intakeService.emailConsentLink(intake.intakeId);
        result.sentTo = sent.sentTo;
      } catch (failure) {
        const reason = failure instanceof Error ? failure.message : String(failure);
        result.error = reason.slice(0, MAX_ERROR_LENGTH);
        this.logger.error(
          { err: failure, intakeId: intake.intakeId },
          'could not email the consent link after an email change',
        );
      }
      results.push(result);
    }
    return results;
  }
}
