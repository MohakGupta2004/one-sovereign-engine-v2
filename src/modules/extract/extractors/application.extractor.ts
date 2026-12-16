import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient, AiResult } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Application, AssignmentRole } from '../../../generated/prisma/client';
import { caseNotFound } from '../extract.errors';
import type { ExtractRepository, NewApplication } from '../extract.repository';
import {
  type UploadedDoc,
  addFirstPageToPdf,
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

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function addPerson(people: NewApplication[], name: string, assignmentRole: AssignmentRole | null) {
  const trimmed = name.trim();
  if (trimmed.length === 0) return;
  people.push({ name: trimmed, assignmentRole });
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

export class ApplicationExtractor implements Extractor<Application[]> {
  fieldName = 'applications';

  private ai: AiClient | null;
  private repository: ExtractRepository;

  constructor(ai: AiClient | null, repository: ExtractRepository) {
    this.ai = ai;
    this.repository = repository;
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

    if (docs.length === 0) {
      throw new AppError(400, 'no_files', 'No files were uploaded.');
    }

    if (!this.ai) {
      throw new AppError(503, 'ai_unavailable', 'AI extraction is not configured.');
    }

    const isAssignment = caseRow.purchaseType === 'ASSIGNMENT';
    const people = await this.readPeople(this.ai, caseId, docs, isAssignment);

    if (people.length !== caseRow.noOfApplicant) {
      throw new AppError(
        422,
        'applicant_count_mismatch',
        `Expected ${caseRow.noOfApplicant} applicants but found ${people.length} in the documents.`,
      );
    }

    if (isAssignment) checkAssignmentRoles(people);

    return this.repository.createApplications(caseId, people);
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
