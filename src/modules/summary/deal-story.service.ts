import { calculateCost } from '../../ai/ai-cost';
import type { AiClient } from '../../ai/openai-client';
import { AppError } from '../../errors/app-error';
import type { Case, Document, DocumentType } from '../../generated/prisma/client';
import type { Logger } from '../../logger';
import type { DocumentStorage } from '../../storage/document-storage';
import { storageUnavailable } from '../documents/documents.errors';
import type { DocumentRepository } from '../documents/documents.repository';
import { caseNotFound, noProperties } from '../extract/extract.errors';
import type { ExtractRepository } from '../extract/extract.repository';
import type { UploadedDoc } from '../extract/extractors';
import { buildPagesPrompt, readSelectedPages } from '../extract/extractors/universal.extractor';
import {
  hasBlankStory,
  lenderFactsText,
  storedFactsText,
  timingText,
  weakCreditNote,
} from './deal-story-facts';
import {
  STORY_FACTS_PROMPT,
  STORY_PROMPT,
  storyFactsSchema,
  storySchema,
} from './deal-story-prompt';
import { storyEmpty, storyExists } from './summary.errors';
import type { SummaryService } from './summary.service';

const MODEL = 'gpt-5.4-mini';

const STORY_DOCUMENT_TYPES: DocumentType[] = ['APPLICATION', 'PURCHASE_CONTRACT', 'APPRAISAL'];
const MAX_PAGES_PER_DOC = 20;
const DOCUMENTS_NOT_READ_NOTE = 'The documents could not be read for this text.';

function selectFirstPages(pageTexts: string[]) {
  const pageIndexes: number[] = [];
  const count = Math.min(MAX_PAGES_PER_DOC, pageTexts.length);
  for (let index = 0; index < count; index++) pageIndexes.push(index);
  return pageIndexes;
}

// Writes the blank purpose, use of funds and exit strategy of a case.
export class DealStoryService {
  private ai: AiClient | null;
  private summaryService: SummaryService;
  private extractRepository: ExtractRepository;
  private documentRepository: DocumentRepository;
  private storage: DocumentStorage | null;
  private logger: Logger;

  constructor(
    ai: AiClient | null,
    summaryService: SummaryService,
    extractRepository: ExtractRepository,
    documentRepository: DocumentRepository,
    storage: DocumentStorage | null,
    logger: Logger,
  ) {
    this.ai = ai;
    this.summaryService = summaryService;
    this.extractRepository = extractRepository;
    this.documentRepository = documentRepository;
    this.storage = storage;
    this.logger = logger;
  }

  async hasBlankFields(caseId: string) {
    const caseRow = await this.extractRepository.findCase(caseId);
    if (!caseRow) throw caseNotFound();
    return hasBlankStory(caseRow);
  }

  async write(caseId: string): Promise<{ case: Case; brokerNotes: string[] }> {
    const summary = await this.summaryService.getSummary(caseId);
    const ai = this.ai;
    if (!ai) throw new AppError(503, 'ai_unavailable', 'AI extraction is not configured.');
    if (summary.properties.length === 0) throw noProperties();
    if (!hasBlankStory(summary.case)) throw storyExists();

    const intake = await this.documentRepository.findIntake(caseId);
    const documents = await this.listStoryDocuments(caseId);
    const pages = await this.readDocuments(caseId, documents);

    // Step 1: sort everything about the case into facts for the lender and notes for the broker.
    let prompt = storedFactsText(summary, intake);
    let sorted;
    if (pages) {
      prompt += `\n\n${buildPagesPrompt(pages.pageLabels, pages.texts)}`;
      const file = {
        bytes: pages.pdfBytes,
        filename: 'deal-story.pdf',
        mimeType: 'application/pdf',
      };
      sorted = await ai.parseFile(MODEL, STORY_FACTS_PROMPT, prompt, file, storyFactsSchema);
    } else {
      sorted = await ai.parseText(MODEL, STORY_FACTS_PROMPT, prompt, storyFactsSchema);
    }
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, sorted.usage));
    const facts = sorted.data;

    // Step 2: write from the sorted facts only.
    const lenderText = lenderFactsText(summary, facts, intake);
    const written = await ai.parseText(MODEL, STORY_PROMPT, lenderText, storySchema);
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, written.usage));

    const property = written.data.purpose_property.trim();
    const people = written.data.purpose_people.trim();
    // The timing sentences alone are not a purpose.
    let purpose = '';
    if (property || people) {
      const appraisers: string[] = [];
      for (const row of summary.properties) {
        if (row.appraiser) appraisers.push(row.appraiser);
      }
      const timing = timingText(summary.case.completionDate, appraisers, new Date());
      purpose = [property, people, timing].filter((part) => part !== '').join('\n\n');
    }
    let exitStrategy = written.data.exit_strategy.trim();
    // A purchase with no known use supports no exit: whatever was written is a guess.
    const isPlainPurchase = summary.template === 'PURCHASE';
    if (isPlainPurchase && facts.property_use === 'unknown' && !facts.stated_exit) {
      exitStrategy = '';
    }
    const story = {
      purpose,
      useOfFunds: written.data.use_of_funds.trim(),
      exitStrategy,
    };
    if (!story.purpose && !story.useOfFunds && !story.exitStrategy) throw storyEmpty();
    const caseRow = await this.extractRepository.fillDealStory(caseId, story);

    const brokerNotes: string[] = [];
    const creditNote = weakCreditNote(summary.applicants);
    if (creditNote) brokerNotes.push(creditNote);
    if (documents.length > 0 && !pages) brokerNotes.push(DOCUMENTS_NOT_READ_NOTE);
    brokerNotes.push(...facts.broker_notes);

    return { case: caseRow, brokerNotes };
  }

  private async listStoryDocuments(caseId: string) {
    const uploaded = await this.documentRepository.listUploaded(caseId);

    const documents: Document[] = [];
    for (const type of STORY_DOCUMENT_TYPES) {
      for (const document of uploaded) {
        if (document.type === type) documents.push(document);
      }
    }
    return documents;
  }

  // The first pages of the documents as one PDF. Null when there are none or they can't be read.
  private async readDocuments(caseId: string, documents: Document[]) {
    if (documents.length === 0) return null;

    try {
      if (!this.storage) throw storageUnavailable();
      const docs: UploadedDoc[] = [];
      for (const document of documents) {
        const bytes = await this.storage.read(document.objectId);
        docs.push({ filename: document.filename, mimeType: document.mimeType, bytes });
      }
      return await readSelectedPages(docs, selectFirstPages);
    } catch (error) {
      this.logger.warn({ err: error, caseId }, 'deal story documents not read');
      return null;
    }
  }
}
