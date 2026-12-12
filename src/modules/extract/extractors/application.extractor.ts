import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient, AiResult } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Application } from '../../../generated/prisma/client';
import { caseNotFound } from '../extract.errors';
import type { ExtractRepository } from '../extract.repository';
import {
  type UploadedDoc,
  addFirstPageToPdf,
  getFirstPageText,
  hasEnoughText,
  isImage,
  isPdf,
} from './base.extractor';
import type { Extractor } from './extractor';

const MODEL = 'gpt-5.4-mini';
const SYSTEM_PROMPT = `You read mortgage application documents and list every applicant.
One document can cover more than one person (for example a joint application for a couple), and one person can appear in more than one document.
Return each distinct applicant exactly once with their full name as written. Do not invent people.`;
const applicantsSchema = z.object({ applicants: z.array(z.object({ name: z.string() })) });

function buildPrompt(expectedCount: number, texts: string[]): string {
  let prompt = `Expected number of applicants: ${expectedCount}.`;
  for (const text of texts) {
    prompt += `\n\n${text}`;
  }
  return prompt;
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

    const names = await this.readNames(this.ai, caseId, docs, caseRow.noOfApplicant);
    if (names.length !== caseRow.noOfApplicant) {
      throw new AppError(
        422,
        'applicant_count_mismatch',
        `Expected ${caseRow.noOfApplicant} applicants but found ${names.length} in the documents.`,
      );
    }

    return this.repository.createApplications(caseId, names);
  }

  private async readNames(
    ai: AiClient,
    caseId: string,
    docs: UploadedDoc[],
    expectedCount: number,
  ): Promise<string[]> {
    const texts: string[] = [];
    const scanned = await PDFDocument.create();
    let scannedCount = 0;

    for (let index = 0; index < docs.length; index++) {
      const doc = docs[index];
      if (!isPdf(doc) && !isImage(doc)) {
        throw new AppError(
          400,
          'unsupported_file',
          `Only PDF, PNG and JPEG files are supported: ${doc.filename}`,
        );
      }

      // Scanned PDFs and images go into one PDF for the vision call.
      let text = '';
      try {
        if (isPdf(doc)) text = await getFirstPageText(doc.bytes);
        if (!hasEnoughText(text)) await addFirstPageToPdf(scanned, doc);
      } catch {
        throw new AppError(400, 'unreadable_file', `Could not read ${doc.filename}.`);
      }

      if (hasEnoughText(text)) {
        texts.push(`Document ${index + 1} (${doc.filename}):\n${text}`);
      } else {
        scannedCount++;
      }
    }

    const prompt = buildPrompt(expectedCount, texts);
    let result: AiResult<z.infer<typeof applicantsSchema>>;

    if (scannedCount === 0) {
      result = await ai.parseText(MODEL, SYSTEM_PROMPT, prompt, applicantsSchema);
    } else {
      const scannedBytes = await scanned.save();
      result = await ai.parseFile(
        MODEL,
        SYSTEM_PROMPT,
        prompt,
        { bytes: scannedBytes, filename: 'scanned-applications.pdf', mimeType: 'application/pdf' },
        applicantsSchema,
      );
    }

    // Save the cost first: the call is paid even if the result is rejected below.
    await this.repository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    const names: string[] = [];
    for (const applicant of result.data.applicants) {
      const name = applicant.name.trim();
      if (name.length > 0) names.push(name);
    }
    return names;
  }
}
