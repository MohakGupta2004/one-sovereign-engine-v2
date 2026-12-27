import type { Application, AssignmentRole } from '../../generated/prisma/client';
import { applicationNotFound, assignmentNeedsBothSides } from './extract.errors';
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
    // Clearing a role (null) is always allowed: it is how roles are swapped.
    if (data.assignmentRole) await this.checkBothSides(row, data.assignmentRole);
    return this.repository.updateApplication(applicationId, data);
  }

  async deleteApplication(applicationId: string) {
    const row = await this.repository.findApplication(applicationId);
    if (!row) throw applicationNotFound();
    await this.repository.deleteApplication(applicationId);
  }

  // On an assignment, not every applicant may hold the same role. Several may share one.
  private async checkBothSides(row: Application, role: AssignmentRole) {
    const caseRow = await this.repository.findCase(row.caseId);
    if (caseRow?.purchaseType !== 'ASSIGNMENT') return;

    const applications = await this.repository.listApplications(row.caseId);
    // A lone applicant may take either role: the other side is not added yet.
    if (applications.length < 2) return;

    for (const other of applications) {
      if (other.applicationId === row.applicationId) continue;
      if (other.assignmentRole !== role) return;
    }
    throw assignmentNeedsBothSides(role);
  }
}
