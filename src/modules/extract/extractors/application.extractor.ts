import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

import type { AiClient, AiResult } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import {
  type UploadedDoc,
  addFirstPageToPdf,
  getFirstPageText,
  hasEnoughText,
  isImage,
  isPdf,
} from './base.extractor';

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

export class ApplicationExtractor {
  private ai: AiClient;

  constructor(ai: AiClient) {
    this.ai = ai;
  }

  async extractNames(docs: UploadedDoc[], expectedCount: number): Promise<string[]> {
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
      result = await this.ai.parseText(MODEL, SYSTEM_PROMPT, prompt, applicantsSchema);
    } else {
      const scannedBytes = await scanned.save();
      result = await this.ai.parseFile(
        MODEL,
        SYSTEM_PROMPT,
        prompt,
        { bytes: scannedBytes, filename: 'scanned-applications.pdf', mimeType: 'application/pdf' },
        applicantsSchema,
      );
    }

    const names: string[] = [];
    for (const applicant of result.data.applicants) {
      const name = applicant.name.trim();
      if (name.length > 0) names.push(name);
    }
    return names;
  }
}
