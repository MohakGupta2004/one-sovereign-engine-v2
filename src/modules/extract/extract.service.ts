import { AppError } from '../../errors/app-error';
import type { ExtractRepository } from './extract.repository';
import type { ApplicationUpdateData, CaseUpdateData } from './extract.schemas';
import type { ApplicationExtractor, UploadedDoc } from './extractors';

function caseNotFound() {
  return new AppError(404, 'case_not_found', 'Case not found.');
}

function applicationNotFound() {
  return new AppError(404, 'application_not_found', 'Application not found.');
}

export class ExtractService {
  private repository: ExtractRepository;
  private applicationExtractor: ApplicationExtractor | null;

  constructor(repository: ExtractRepository, applicationExtractor: ApplicationExtractor | null) {
    this.repository = repository;
    this.applicationExtractor = applicationExtractor;
  }

  createCase(caseName: string, noOfApplicant: number) {
    return this.repository.createCase(caseName, noOfApplicant);
  }

  listCases() {
    return this.repository.listCases();
  }

  async getCase(caseId: string) {
    const row = await this.repository.findCase(caseId);
    if (!row) throw caseNotFound();
    return row;
  }

  async updateCase(caseId: string, data: CaseUpdateData) {
    const row = await this.repository.findCase(caseId);
    if (!row) throw caseNotFound();
    return this.repository.updateCase(caseId, data);
  }

  async deleteCase(caseId: string) {
    const row = await this.repository.findCase(caseId);
    if (!row) throw caseNotFound();
    await this.repository.deleteCase(caseId);
  }

  async uploadApplications(caseId: string, docs: UploadedDoc[]) {
    const caseRow = await this.repository.findCase(caseId);
    if (!caseRow) throw caseNotFound();

    const existingCount = await this.repository.countApplications(caseId);
    if (existingCount > 0) {
      throw new AppError(
        409,
        'applications_exist',
        'This case already has applicants. Delete them first.',
      );
    }

    if (docs.length === 0) {
      throw new AppError(400, 'no_files', 'No files were uploaded.');
    }

    if (!this.applicationExtractor) {
      throw new AppError(503, 'ai_unavailable', 'AI extraction is not configured.');
    }

    const names = await this.applicationExtractor.extractNames(docs, caseRow.noOfApplicant);
    if (names.length !== caseRow.noOfApplicant) {
      throw new AppError(
        422,
        'applicant_count_mismatch',
        `Expected ${caseRow.noOfApplicant} applicants but found ${names.length} in the documents.`,
      );
    }

    return this.repository.createApplications(caseId, names);
  }

  listApplications(caseId: string) {
    return this.repository.listApplications(caseId);
  }

  async getApplication(applicationId: string) {
    const row = await this.repository.findApplication(applicationId);
    if (!row) throw applicationNotFound();
    return row;
  }

  async updateApplication(applicationId: string, data: ApplicationUpdateData) {
    const row = await this.repository.findApplication(applicationId);
    if (!row) throw applicationNotFound();
    return this.repository.updateApplication(applicationId, data);
  }

  async deleteApplication(applicationId: string) {
    const row = await this.repository.findApplication(applicationId);
    if (!row) throw applicationNotFound();
    await this.repository.deleteApplication(applicationId);
  }
}
