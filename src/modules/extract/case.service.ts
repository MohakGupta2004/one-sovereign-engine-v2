import type { DocumentService } from '../documents/document.service';
import type { PictureService } from '../pictures/picture.service';
import { caseNotFound } from './extract.errors';
import type { ExtractRepository } from './extract.repository';
import type { CaseUpdateData, CreateCaseData } from './extract.schemas';

export class CaseService {
  private repository: ExtractRepository;
  private documentService: DocumentService;
  private pictureService: PictureService;

  constructor(
    repository: ExtractRepository,
    documentService: DocumentService,
    pictureService: PictureService,
  ) {
    this.repository = repository;
    this.documentService = documentService;
    this.pictureService = pictureService;
  }

  createCase(data: CreateCaseData) {
    return this.repository.createCase(data);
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
    this.documentService.checkNotRunning(caseId);

    // Read the object names before the rows that hold them are gone.
    const objectIds = await this.documentService.listObjectIds(caseId);
    objectIds.push(...(await this.pictureService.listObjectIds(caseId)));
    await this.repository.deleteCase(caseId);
    this.documentService.deleteObjectsInBackground(objectIds);
  }
}
