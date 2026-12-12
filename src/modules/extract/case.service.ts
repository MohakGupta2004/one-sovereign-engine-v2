import { caseNotFound } from './extract.errors';
import type { ExtractRepository } from './extract.repository';
import type { CaseUpdateData } from './extract.schemas';

export class CaseService {
  private repository: ExtractRepository;

  constructor(repository: ExtractRepository) {
    this.repository = repository;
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

  async getAiCost(caseId: string) {
    const row = await this.repository.findCase(caseId);
    if (!row) throw caseNotFound();
    return { caseId: row.caseId, aiCost: row.aiCost };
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
}
