import { AppError } from '../../errors/app-error';
import type { Application, NetWorthType } from '../../generated/prisma/client';
import { applicationNotFound, caseNotFound, financialRecordNotFound } from './extract.errors';
import type { ExtractRepository } from './extract.repository';
import type { CreateFinancialRecordData, UpdateFinancialRecordData } from './extract.schemas';
import type {
  FinancialRecordRepository,
  FinancialRecordUpdate,
} from './financial-record.repository';

function invalidSecondaryApplicants() {
  return new AppError(
    400,
    'invalid_secondary_applicants',
    'The secondary applicants are not valid for this net worth statement.',
  );
}

function applicantAlreadyCombined() {
  return new AppError(
    409,
    'applicant_already_combined',
    'This applicant is already part of another net worth statement.',
  );
}

function containsId(ids: string[], id: string): boolean {
  for (const current of ids) {
    if (current === id) return true;
  }
  return false;
}

export class FinancialRecordService {
  private financialRecordRepository: FinancialRecordRepository;
  private extractRepository: ExtractRepository;

  constructor(
    financialRecordRepository: FinancialRecordRepository,
    extractRepository: ExtractRepository,
  ) {
    this.financialRecordRepository = financialRecordRepository;
    this.extractRepository = extractRepository;
  }

  async listFinancialRecords(caseId: string) {
    const caseRow = await this.extractRepository.findCase(caseId);
    if (!caseRow) throw caseNotFound();
    return this.financialRecordRepository.listByCase(caseId);
  }

  async getFinancialRecord(financialRecordId: string) {
    const row = await this.financialRecordRepository.find(financialRecordId);
    if (!row) throw financialRecordNotFound();
    return row;
  }

  async createFinancialRecord(body: CreateFinancialRecordData) {
    const primary = await this.extractRepository.findApplication(body.applicationId);
    if (!primary) throw applicationNotFound();

    const existing = await this.financialRecordRepository.findByApplicant(primary.applicationId);
    if (existing) {
      throw new AppError(
        409,
        'financial_record_exists',
        'This applicant already has a financial record.',
      );
    }

    const currentPrimaryId = await this.financialRecordRepository.findPrimaryOf(
      primary.applicationId,
    );
    if (currentPrimaryId !== null) throw applicantAlreadyCombined();

    await this.checkSecondaries(primary, body.netWorthType, body.secondaryApplicantIds);

    return this.financialRecordRepository.create({
      applicationId: primary.applicationId,
      netWorthType: body.netWorthType,
      netWorth: body.netWorth,
      secondaryApplicantIds: body.secondaryApplicantIds,
    });
  }

  async updateFinancialRecord(financialRecordId: string, body: UpdateFinancialRecordData) {
    const current = await this.financialRecordRepository.find(financialRecordId);
    if (!current) throw financialRecordNotFound();

    const primary = await this.extractRepository.findApplication(current.applicationId);
    if (!primary) throw applicationNotFound();

    const finalType = body.netWorthType ?? current.netWorthType;

    let finalSecondaryApplicantIds: string[] = [];
    if (body.secondaryApplicantIds !== undefined) {
      finalSecondaryApplicantIds = body.secondaryApplicantIds;
    } else {
      for (const secondary of current.secondaryApplicants) {
        finalSecondaryApplicantIds.push(secondary.applicationId);
      }
    }

    // Switching to INDIVIDUAL without naming secondaries means "no secondaries".
    if (finalType === 'INDIVIDUAL' && body.secondaryApplicantIds === undefined) {
      finalSecondaryApplicantIds = [];
    }

    await this.checkSecondaries(primary, finalType, finalSecondaryApplicantIds);

    const data: FinancialRecordUpdate = {
      netWorthType: finalType,
      secondaryApplicantIds: finalSecondaryApplicantIds,
    };
    if (body.netWorth !== undefined) data.netWorth = body.netWorth;

    return this.financialRecordRepository.update(financialRecordId, data);
  }

  async deleteFinancialRecord(financialRecordId: string) {
    const row = await this.financialRecordRepository.find(financialRecordId);
    if (!row) throw financialRecordNotFound();
    await this.financialRecordRepository.delete(financialRecordId);
  }

  private async checkSecondaries(
    primary: Application,
    netWorthType: NetWorthType,
    secondaryApplicantIds: string[],
  ) {
    if (netWorthType === 'INDIVIDUAL') {
      if (secondaryApplicantIds.length > 0) throw invalidSecondaryApplicants();
      return;
    }

    if (secondaryApplicantIds.length === 0) throw invalidSecondaryApplicants();

    const seenIds: string[] = [];
    for (const secondaryApplicantId of secondaryApplicantIds) {
      if (secondaryApplicantId === primary.applicationId) throw invalidSecondaryApplicants();
      if (containsId(seenIds, secondaryApplicantId)) throw invalidSecondaryApplicants();
      seenIds.push(secondaryApplicantId);

      const secondary = await this.extractRepository.findApplication(secondaryApplicantId);
      if (!secondary) throw applicationNotFound();
      if (secondary.caseId !== primary.caseId) throw invalidSecondaryApplicants();

      const ownRecord = await this.financialRecordRepository.findByApplicant(
        secondary.applicationId,
      );
      if (ownRecord) throw applicantAlreadyCombined();

      const currentPrimaryIdOfSecondary = await this.financialRecordRepository.findPrimaryOf(
        secondary.applicationId,
      );
      // Already under this same primary is fine (an update keeping it).
      if (
        currentPrimaryIdOfSecondary !== null &&
        currentPrimaryIdOfSecondary !== primary.applicationId
      ) {
        throw applicantAlreadyCombined();
      }
    }
  }
}
