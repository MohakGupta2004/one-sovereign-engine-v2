import { applicationNotFound } from './extract.errors';
import type { ExtractRepository } from './extract.repository';
import type { ApplicationUpdateData } from './extract.schemas';

export class ApplicationService {
  private repository: ExtractRepository;

  constructor(repository: ExtractRepository) {
    this.repository = repository;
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
