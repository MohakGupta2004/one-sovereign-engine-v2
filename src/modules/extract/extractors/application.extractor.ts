import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient, AiResult } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Application, AssignmentRole, Case } from '../../../generated/prisma/client';
import type { Logger } from '../../../logger';
import { normalizeName } from '../applicant-merge';
import { caseNotFound } from '../extract.errors';
import type { ExtractRepository, MergeResult, NewApplication } from '../extract.repository';
import type { ApplicationUpdateData } from '../extract.schemas';
import { findApplicant } from './applicant-matcher';
import {
  type UploadedDoc,
  addFirstPageToPdf,
  getAllPagesText,
  getFirstPageText,
  hasEnoughText,
  isImage,
  isPdf,
  unreadableFile,
  unsupportedFile,
} from './base.extractor';
import type { Extractor } from './extractor';

const MODEL = 'gpt-5.4-mini';
const SYSTEM_PROMPT = `You read mortgage application documents.
For each document, return the legal name of the primary borrower (the main applicant), exactly as written.
Return one entry per document, in the same order as the documents.
Ignore every other person: the spouse or partner, co-signers, references and employers. Never return their names.
Do not invent names.`;
const ASSIGNMENT_PROMPT = `${SYSTEM_PROMPT}
This is an assignment of a purchase contract. The ASSIGNOR is the original buyer who assigns the contract; the ASSIGNEE is the new buyer who takes it over.
Give every document's primary borrower a role.`;

// Only pages that mention one of these are read for the totals.
const TOTALS_KEYWORDS = ['total assets', 'total liabilities'];
const TOTALS_PROMPT = `You read pages of mortgage application documents.
For each applicant, return their legal name and the total assets and total liabilities exactly as printed, as numbers without currency symbols or commas.
Use null when a total is not printed. Never add or calculate numbers, and never invent values.`;

const totalsSchema = z.object({
  applicants: z.array(
    z.object({
      name: z.string(),
      total_assets: z.number().nullable(),
      total_liabilities: z.number().nullable(),
    }),
  ),
});

const individualSchema = z.object({
  documents: z.array(z.object({ primaryBorrowerName: z.string() })),
});
const assignmentSchema = z.object({
  documents: z.array(
    z.object({ primaryBorrowerName: z.string(), role: z.enum(['ASSIGNOR', 'ASSIGNEE']) }),
  ),
});

type ReadDocs = { texts: string[]; scannedBytes: Uint8Array | null };

function buildPrompt(texts: string[]): string {
  if (texts.length === 0) return 'Read the attached documents.';
  return texts.join('\n\n');
}

function addPerson(people: NewApplication[], name: string, assignmentRole: AssignmentRole | null) {
  const trimmed = name.trim();
  if (trimmed.length === 0) return;
  people.push({ name: trimmed, assignmentRole });
}

function applicantCountMismatch(expected: number, found: number) {
  return new AppError(
    422,
    'applicant_count_mismatch',
    `Expected ${expected} applicants but found ${found} in the documents.`,
  );
}

// A null role counts as missing, so an assignment cannot save without both sides.
function checkAssignmentRoles(people: NewApplication[]): void {
  let hasAssignor = false;
  let hasAssignee = false;
  for (const person of people) {
    if (person.assignmentRole === 'ASSIGNOR') hasAssignor = true;
    if (person.assignmentRole === 'ASSIGNEE') hasAssignee = true;
  }

  if (!hasAssignor || !hasAssignee) {
    throw new AppError(
      422,
      'assignment_roles_missing',
      'An assignment needs at least one assignor and one assignee in the documents.',
    );
  }
}

// The text of the pages that mention a total. Scanned pages have no text and are skipped.
async function findTotalsPages(docs: UploadedDoc[]): Promise<string[]> {
  const texts: string[] = [];
  for (const doc of docs) {
    if (!isPdf(doc)) continue;
    const pages = await getAllPagesText(doc.bytes);
    for (const page of pages) {
      const lowered = page.toLowerCase();
      if (TOTALS_KEYWORDS.some((keyword) => lowered.includes(keyword))) {
        texts.push(`${doc.filename}:\n${page}`);
      }
    }
  }
  return texts;
}

export class ApplicationExtractor implements Extractor<Application[]> {
  fieldName = 'applications';

  private ai: AiClient | null;
  private repository: ExtractRepository;

  private logger: Logger;

  constructor(ai: AiClient | null, repository: ExtractRepository, logger: Logger) {
    this.ai = ai;
    this.repository = repository;
    this.logger = logger;
  }

  async extract(caseId: string, docs: UploadedDoc[]): Promise<Application[]> {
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

    const people = await this.readApplicants(caseRow, docs);

    if (people.length !== caseRow.noOfApplicant) {
      throw applicantCountMismatch(caseRow.noOfApplicant, people.length);
    }

    if (caseRow.purchaseType === 'ASSIGNMENT') checkAssignmentRoles(people);

    await this.repository.createApplications(caseId, people);
    await this.readTotals(caseId, docs);
    return this.repository.listApplications(caseId);
  }

  // Used by the document pipeline: the case can already have applicants, such as the
  // placeholder made when its intake was approved.
  async extractAndMerge(caseId: string, docs: UploadedDoc[]): Promise<MergeResult> {
    const caseRow = await this.repository.findCase(caseId);
    if (!caseRow) throw caseNotFound();

    const people = await this.readApplicants(caseRow, docs);

    // On a chatbot case nobody typed the number of applicants, so the documents decide it.
    const countFromDocuments = caseRow.borrowerId !== null;
    if (countFromDocuments && people.length === 0) throw applicantCountMismatch(1, 0);
    if (!countFromDocuments && people.length !== caseRow.noOfApplicant) {
      throw applicantCountMismatch(caseRow.noOfApplicant, people.length);
    }

    if (caseRow.purchaseType === 'ASSIGNMENT') checkAssignmentRoles(people);

    const result = await this.repository.mergeApplicants(caseId, people);
    if (countFromDocuments) {
      await this.repository.updateCase(caseId, { noOfApplicant: people.length });
    }
    await this.readTotals(caseId, docs);
    const applications = await this.repository.listApplications(caseId);
    return { applications, changed: result.changed };
  }

  // Total assets and liabilities are a bonus: a failure here never fails the step.
  private async readTotals(caseId: string, docs: UploadedDoc[]): Promise<void> {
    if (!this.ai) return;

    try {
      const texts = await findTotalsPages(docs);
      if (texts.length === 0) return;

      const prompt = texts.join('\n\n');
      const result = await this.ai.parseText(MODEL, TOTALS_PROMPT, prompt, totalsSchema);
      await this.repository.addCaseCost(caseId, calculateCost(MODEL, result.usage));
      await this.saveTotals(caseId, result.data.applicants);
    } catch (error) {
      this.logger.warn({ err: error, caseId }, 'could not read total assets and liabilities');
    }
  }

  private async saveTotals(caseId: string, entries: z.infer<typeof totalsSchema>['applicants']) {
    const applications = await this.repository.listApplications(caseId);

    for (const entry of entries) {
      let matches = findApplicant(entry.name, applications);
      // One applicant and one set of totals belong together, however the name is printed.
      if (applications.length === 1 && entries.length === 1) matches = applications;
      if (matches.length !== 1) continue;

      // Only what was read is written, so hand-typed values survive a rerun.
      const data: ApplicationUpdateData = {};
      if (entry.total_assets !== null && entry.total_assets >= 0) {
        data.totalAssets = entry.total_assets;
      }
      if (entry.total_liabilities !== null && entry.total_liabilities >= 0) {
        data.totalLiabilities = entry.total_liabilities;
      }
      if (Object.keys(data).length === 0) continue;
      await this.repository.updateApplication(matches[0].applicationId, data);
    }
  }

  private async readApplicants(caseRow: Case, docs: UploadedDoc[]): Promise<NewApplication[]> {
    if (docs.length === 0) {
      throw new AppError(400, 'no_files', 'No files were uploaded.');
    }

    if (!this.ai) {
      throw new AppError(503, 'ai_unavailable', 'AI extraction is not configured.');
    }

    const isAssignment = caseRow.purchaseType === 'ASSIGNMENT';
    return this.readPeople(this.ai, caseRow.caseId, docs, isAssignment);
  }

  private async readPeople(
    ai: AiClient,
    caseId: string,
    docs: UploadedDoc[],
    isAssignment: boolean,
  ): Promise<NewApplication[]> {
    const read = await this.readApplicationDocs(docs);
    const prompt = buildPrompt(read.texts);
    const people: NewApplication[] = [];

    const seen = new Set<string>();

    if (isAssignment) {
      const result = await this.askAi(
        ai,
        caseId,
        read,
        ASSIGNMENT_PROMPT,
        prompt,
        assignmentSchema,
      );
      for (const doc of result.data.documents) {
        const key = normalizeName(doc.primaryBorrowerName);
        if (seen.has(key)) continue;
        seen.add(key);
        addPerson(people, doc.primaryBorrowerName, doc.role);
      }
      return people;
    }

    const result = await this.askAi(ai, caseId, read, SYSTEM_PROMPT, prompt, individualSchema);
    for (const doc of result.data.documents) {
      const key = normalizeName(doc.primaryBorrowerName);
      if (seen.has(key)) continue;
      seen.add(key);
      addPerson(people, doc.primaryBorrowerName, null);
    }
    return people;
  }

  private async readApplicationDocs(docs: UploadedDoc[]): Promise<ReadDocs> {
    const texts: string[] = [];
    const scanned = await PDFDocument.create();
    let scannedCount = 0;

    for (let index = 0; index < docs.length; index++) {
      const doc = docs[index];
      if (!isPdf(doc) && !isImage(doc)) throw unsupportedFile(doc.filename);

      // Scanned PDFs and images go into one PDF for the vision call.
      let text = '';
      try {
        if (isPdf(doc)) text = await getFirstPageText(doc.bytes);
        if (!hasEnoughText(text)) await addFirstPageToPdf(scanned, doc);
      } catch {
        throw unreadableFile(doc.filename);
      }

      if (hasEnoughText(text)) {
        texts.push(`Document ${index + 1} (${doc.filename}):\n${text}`);
      } else {
        scannedCount++;
      }
    }

    if (scannedCount === 0) return { texts, scannedBytes: null };
    return { texts, scannedBytes: await scanned.save() };
  }

  private async askAi<S extends z.ZodObject>(
    ai: AiClient,
    caseId: string,
    read: ReadDocs,
    systemPrompt: string,
    prompt: string,
    schema: S,
  ): Promise<AiResult<z.infer<S>>> {
    let result: AiResult<z.infer<S>>;

    if (read.scannedBytes === null) {
      result = await ai.parseText(MODEL, systemPrompt, prompt, schema);
    } else {
      const file = {
        bytes: read.scannedBytes,
        filename: 'scanned-applications.pdf',
        mimeType: 'application/pdf',
      };
      result = await ai.parseFile(MODEL, systemPrompt, prompt, file, schema);
    }

    // Save the cost first: the call is paid even if the result is rejected below.
    await this.repository.addCaseCost(caseId, calculateCost(MODEL, result.usage));
    return result;
  }
}
