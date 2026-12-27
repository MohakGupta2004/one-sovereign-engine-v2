import { AppError } from '../../errors/app-error';
import type { Document, PipelineStep, StepStatus } from '../../generated/prisma/client';
import type { Logger } from '../../logger';
import type { DocumentStorage } from '../../storage/document-storage';
import { caseNotFound } from '../extract/extract.errors';
import { mortgageListSchema } from '../extract/extract.schemas';
import type { ApplicationExtractor, AppraisalExtractor, Extractor } from '../extract/extractors';
import type { UploadedDoc } from '../extract/extractors';
import type { PictureService } from '../pictures/picture.service';
import type { DealStoryService } from '../summary/deal-story.service';
import { getTemplate } from '../summary/template';
import { type ExtractableType, PIPELINE_STAGES, extractableTypes } from './document-types';
import {
  fileNotLoaded,
  nothingToRun,
  pipelineRunning,
  storageUnavailable,
  typeNotExtractable,
} from './documents.errors';
import type { CaseInfo, DocumentRepository } from './documents.repository';
import type { RunPipelineData } from './documents.schemas';

// Broker notes added to the finish message.
const NOTIFIED_NOTES = 2;
const RESTARTED_MESSAGE = 'The server restarted during this step. Run it again.';
const UNEXPECTED_MESSAGE =
  'An unexpected error stopped this step. The details are in the server log.';

export type PipelineExtractors = {
  application: ApplicationExtractor;
  appraisal: AppraisalExtractor;
  creditBureau: Extractor<unknown>;
  annualIncome: Extractor<unknown>;
  netWorth: Extractor<unknown>;
  purchaseContract: Extractor<unknown>;
  mortgageStatement: Extractor<unknown>;
  rentSchedule: Extractor<unknown>;
  constructionBudget: Extractor<unknown>;
  builderBio: Extractor<unknown>;
};

export type StepView = {
  type: ExtractableType;
  status: StepStatus | null;
  error: string | null;
  errorCode: string | null;
  finishedAt: Date | null;
  needsRun: boolean;
};

function typesFor(info: CaseInfo) {
  return extractableTypes(getTemplate(info.transactionType, info.isConstruction));
}

function documentsOfType(documents: Document[], type: ExtractableType) {
  return documents.filter((document) => document.type === type);
}

// True when the type has documents that the last successful run did not read exactly.
// Comparing the ids covers moved, deleted and late documents without extra bookkeeping.
function needsRun(documents: Document[], step: PipelineStep | undefined): boolean {
  if (documents.length === 0) return false;
  if (!step || step.status !== 'DONE') return true;
  if (step.documentIds.length !== documents.length) return true;

  for (const document of documents) {
    if (!step.documentIds.includes(document.documentId)) return true;
  }
  return false;
}

// Which of `candidates` this run should read now.
function chooseTypes(
  candidates: ExtractableType[],
  data: RunPipelineData,
  documents: Document[],
  steps: PipelineStep[],
): ExtractableType[] {
  const chosen: ExtractableType[] = [];
  for (const type of candidates) {
    const typeDocuments = documentsOfType(documents, type);
    if (typeDocuments.length === 0) continue;
    if (data.mode === 'one' && data.type !== type) continue;
    const step = steps.find((row) => row.type === type);
    if (data.mode === 'pending' && !needsRun(typeDocuments, step)) continue;
    chosen.push(type);
  }
  return chosen;
}

// Reads the uploaded documents of a case with the extractors, in the background.
export class PipelineService {
  private repository: DocumentRepository;
  private storage: DocumentStorage | null;
  private extractors: PipelineExtractors;
  private dealStoryService: DealStoryService;
  private pictureService: PictureService;
  private logger: Logger;
  // There is one server process, so memory is enough to stop two runs on one case.
  private runningCases = new Set<string>();

  constructor(
    repository: DocumentRepository,
    storage: DocumentStorage | null,
    extractors: PipelineExtractors,
    dealStoryService: DealStoryService,
    pictureService: PictureService,
    logger: Logger,
  ) {
    this.repository = repository;
    this.storage = storage;
    this.extractors = extractors;
    this.dealStoryService = dealStoryService;
    this.pictureService = pictureService;
    this.logger = logger;
  }

  isRunning(caseId: string) {
    return this.runningCases.has(caseId);
  }

  async getSteps(info: CaseInfo, documents: Document[]): Promise<StepView[]> {
    const steps = await this.repository.listSteps(info.caseId);

    const views: StepView[] = [];
    for (const type of typesFor(info)) {
      const step = steps.find((row) => row.type === type);
      views.push({
        type,
        status: step ? step.status : null,
        error: step ? step.error : null,
        errorCode: step ? step.errorCode : null,
        finishedAt: step ? step.finishedAt : null,
        needsRun: needsRun(documentsOfType(documents, type), step),
      });
    }
    return views;
  }

  async failInterruptedSteps() {
    await this.repository.failRunningSteps(RESTARTED_MESSAGE, 'server_restarted');
  }

  // Resolves once the run has started, not when it ends.
  async start(caseId: string, data: RunPipelineData) {
    if (this.runningCases.has(caseId)) throw pipelineRunning();
    // Claimed before the first await, so a double click cannot start two runs.
    this.runningCases.add(caseId);

    let info: CaseInfo;
    try {
      info = await this.checkCanRun(caseId, data);
    } catch (error) {
      this.runningCases.delete(caseId);
      throw error;
    }

    // Not awaited: run() handles its own errors and frees the case when it ends.
    void this.run(info, data);
  }

  // The broker's button. It takes the same lock as a run, so the two can't write at once.
  async writeStory(caseId: string) {
    if (this.runningCases.has(caseId)) throw pipelineRunning();
    this.runningCases.add(caseId);
    try {
      return await this.dealStoryService.write(caseId);
    } finally {
      this.runningCases.delete(caseId);
    }
  }

  // The broker's button, under the same lock.
  async findPictures(caseId: string) {
    if (this.runningCases.has(caseId)) throw pipelineRunning();
    this.runningCases.add(caseId);
    try {
      await this.pictureService.extractFromAppraisal(caseId);
      return await this.pictureService.list(caseId);
    } finally {
      this.runningCases.delete(caseId);
    }
  }

  private async checkCanRun(caseId: string, data: RunPipelineData) {
    const info = await this.repository.findCaseInfo(caseId);
    if (!info) throw caseNotFound();

    const types = typesFor(info);
    if (data.mode === 'one' && !types.some((type) => type === data.type)) {
      throw typeNotExtractable();
    }
    if (!this.storage) throw storageUnavailable();

    const documents = await this.repository.listUploaded(caseId);
    const steps = await this.repository.listSteps(caseId);
    if (chooseTypes(types, data, documents, steps).length === 0) throw nothingToRun();
    return info;
  }

  private async run(info: CaseInfo, data: RunPipelineData) {
    let read = 0;
    let failed = 0;
    let appraisalRead = false;
    try {
      const allowed = typesFor(info);
      for (const stage of PIPELINE_STAGES) {
        // Worked out per stage: an earlier stage can make a later step need a run again.
        const documents = await this.repository.listUploaded(info.caseId);
        const steps = await this.repository.listSteps(info.caseId);
        const candidates = stage.filter((type) => allowed.includes(type));
        const types = chooseTypes(candidates, data, documents, steps);

        const results = await Promise.allSettled(
          types.map((type) => this.runStep(info.caseId, type, documentsOfType(documents, type))),
        );
        for (let index = 0; index < results.length; index++) {
          const result = results[index];
          if (result.status === 'fulfilled' && result.value) {
            read++;
            if (types[index] === 'APPRAISAL') appraisalRead = true;
            continue;
          }
          failed++;
          if (result.status === 'rejected') {
            this.logger.error({ err: result.reason, caseId: info.caseId }, 'pipeline step crashed');
          }
        }
      }

      let message = `${info.caseName}: ${read} read, ${failed} failed.`;
      if (appraisalRead) {
        message += await this.addPicturesAfterRun(info.caseId);
        message += await this.writeStoryAfterRun(info.caseId);
      }
      await this.repository.createNotification(info.caseId, 'PIPELINE_FINISHED', message);
    } catch (error) {
      this.logger.error({ err: error, caseId: info.caseId }, 'pipeline run failed');
    } finally {
      this.runningCases.delete(info.caseId);
    }
  }

  // What the finish message gets to add. A failure here never changes the result of the run.
  private async addPicturesAfterRun(caseId: string) {
    try {
      const added = await this.pictureService.extractFromAppraisal(caseId);
      if (added === 0) return '';
      if (added === 1) return ' 1 picture added to the summary.';
      return ` ${added} pictures added to the summary.`;
    } catch (error) {
      this.logger.error({ err: error, caseId }, 'pictures not read from the appraisal');
      return '';
    }
  }

  // What the finish message gets to add. A failure here never changes the result of the run.
  private async writeStoryAfterRun(caseId: string) {
    try {
      if (!(await this.dealStoryService.hasBlankFields(caseId))) return '';

      const { brokerNotes } = await this.dealStoryService.write(caseId);
      let text = ' Purpose and exit strategy written.';
      if (brokerNotes.length > 0) {
        text += ` Check: ${brokerNotes.slice(0, NOTIFIED_NOTES).join(' ')}`;
      }
      return text;
    } catch (error) {
      this.logger.error({ err: error, caseId }, 'deal story failed');
      return '';
    }
  }

  // True when the documents were read.
  private async runStep(caseId: string, type: ExtractableType, documents: Document[]) {
    const step: PipelineStep = {
      caseId,
      type,
      status: 'RUNNING',
      error: null,
      errorCode: null,
      documentIds: documents.map((document) => document.documentId),
      startedAt: new Date(),
      finishedAt: null,
    };
    await this.repository.saveStep(step);

    try {
      const docs = await this.download(documents);
      await this.extract(caseId, type, docs);
      step.status = 'DONE';
    } catch (error) {
      step.status = 'FAILED';
      if (error instanceof AppError) {
        step.error = error.message;
        step.errorCode = error.code;
      } else {
        step.error = UNEXPECTED_MESSAGE;
        step.errorCode = 'unexpected_error';
      }
      // A document that fails a check is normal. Everything else needs the original error in the log.
      if (!(error instanceof AppError) || error.status >= 500 || error.cause) {
        this.logger.error({ err: error, caseId, type }, 'pipeline step failed');
      }
    }

    step.finishedAt = new Date();
    await this.repository.saveStep(step);
    return step.status === 'DONE';
  }

  private async download(documents: Document[]) {
    if (!this.storage) throw storageUnavailable();

    const docs: UploadedDoc[] = [];
    for (const document of documents) {
      let bytes: Uint8Array;
      try {
        bytes = await this.storage.read(document.objectId);
      } catch (error) {
        throw fileNotLoaded(document.filename, error);
      }
      docs.push({ filename: document.filename, mimeType: document.mimeType, bytes });
    }
    return docs;
  }

  private async extract(caseId: string, type: ExtractableType, docs: UploadedDoc[]) {
    if (type === 'APPLICATION') {
      const result = await this.extractors.application.extractAndMerge(caseId, docs);
      // The people changed, so their documents have to be matched to them again.
      if (result.changed) {
        const types: ExtractableType[] = ['CREDIT_BUREAU', 'ANNUAL_INCOME', 'NET_WORTH'];
        await this.repository.deleteSteps(caseId, types);
      }
    } else if (type === 'APPRAISAL') {
      const properties = await this.extractors.appraisal.extract(caseId, docs);
      // A property without a price, mortgage or rent lost what those documents gave it,
      // so they are read again.
      const types: ExtractableType[] = [];
      if (properties.some((property) => property.purchasePrice === null)) {
        types.push('PURCHASE_CONTRACT');
      }
      if (properties.some((row) => mortgageListSchema.parse(row.existingMortgages).length === 0)) {
        types.push('MORTGAGE_STATEMENT');
      }
      if (properties.some((property) => property.monthlyRent === null)) {
        types.push('RENT_SCHEDULE');
      }
      await this.repository.deleteSteps(caseId, types);
    } else if (type === 'CREDIT_BUREAU') {
      await this.extractors.creditBureau.extract(caseId, docs);
    } else if (type === 'ANNUAL_INCOME') {
      await this.extractors.annualIncome.extract(caseId, docs);
    } else if (type === 'NET_WORTH') {
      await this.extractors.netWorth.extract(caseId, docs);
    } else if (type === 'PURCHASE_CONTRACT') {
      await this.extractors.purchaseContract.extract(caseId, docs);
    } else if (type === 'MORTGAGE_STATEMENT') {
      await this.extractors.mortgageStatement.extract(caseId, docs);
    } else if (type === 'RENT_SCHEDULE') {
      await this.extractors.rentSchedule.extract(caseId, docs);
    } else if (type === 'CONSTRUCTION_BUDGET') {
      await this.extractors.constructionBudget.extract(caseId, docs);
    } else {
      await this.extractors.builderBio.extract(caseId, docs);
    }
  }
}
