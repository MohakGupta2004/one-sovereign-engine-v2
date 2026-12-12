import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Application } from '../../../generated/prisma/client';
import { caseNotFound } from '../extract.errors';
import type { CreditScoreUpdate, ExtractRepository } from '../extract.repository';
import { MAX_CREDIT_SCORE, MIN_CREDIT_SCORE } from '../extract.schemas';
import { containsId, matchApplicant } from './applicant-matcher';
import {
  type UploadedDoc,
  imageToPng,
  isImage,
  isPdf,
  renderPdfPagesToPng,
  unreadableFile,
  unsupportedFile,
} from './base.extractor';
import type { Extractor } from './extractor';

const MODEL = 'gpt-5.4-mini';
// Every page is a high-detail image, so keep one request bounded.
const MAX_PAGES = 40;

const SYSTEM_PROMPT = `You read credit bureau reports (for example Equifax or TransUnion) for a mortgage case.
The images are pages of the uploaded files. One file may hold one person's report or several people's reports, and one person may have more than one report.
Return one entry per person who has a credit score:
- applicant_name: the case applicant this report belongs to, written exactly as in the list of case applicants. Reports often print the name surname first (for example "HUI, XIAOXI") or list other names (AKA, previous surnames); use them to find the right applicant. If the person is not in the list, write their name as printed on the report.
- credit_score: the credit score number exactly as printed (for example next to "FICO SCORE", "BEACON", "ERS" or "CREDIT SCORE"), as a whole number. Never estimate or calculate it. Do not use other numbers such as account numbers, balances or inquiry counts.
If one person has several reports, use the score from the most recent report date.
Only include people whose credit score is printed in the images. Do not invent people or scores.`;

const creditScoreSchema = z.object({
  credit_scores: z.array(
    z.object({
      applicant_name: z.string(),
      credit_score: z.number().int(),
    }),
  ),
});

type CreditScoreEntry = z.infer<typeof creditScoreSchema>['credit_scores'][number];

type ReadPagesResult = { images: Uint8Array[]; labels: string[] };

function buildPrompt(applicants: Application[], labels: string[]): string {
  let prompt = 'Applicants on this case:';
  for (const applicant of applicants) {
    prompt += `\n${applicant.name}`;
  }

  // Each page is a separate image, so say where each one came from.
  prompt += '\n\nImages in order:';
  for (let index = 0; index < labels.length; index++) {
    prompt += `\nImage ${index + 1} = ${labels[index]}`;
  }
  return prompt;
}

function invalidScore(score: number, name: string) {
  return new AppError(
    422,
    'invalid_credit_score',
    `Credit score ${score} for ${name} is outside ${MIN_CREDIT_SCORE}-${MAX_CREDIT_SCORE}.`,
  );
}

export class CreditScoreExtractor implements Extractor<Application[]> {
  fieldName = 'credit-scores';

  private ai: AiClient | null;
  private repository: ExtractRepository;

  constructor(ai: AiClient | null, repository: ExtractRepository) {
    this.ai = ai;
    this.repository = repository;
  }

  async extract(caseId: string, docs: UploadedDoc[]): Promise<Application[]> {
    const caseRow = await this.repository.findCase(caseId);
    if (!caseRow) throw caseNotFound();

    if (docs.length === 0) {
      throw new AppError(400, 'no_files', 'No files were uploaded.');
    }

    if (!this.ai) {
      throw new AppError(503, 'ai_unavailable', 'AI extraction is not configured.');
    }

    // Fetch the applicants once: the prompt, name matching and saving all use them.
    const applicants = await this.repository.listApplications(caseId);
    if (applicants.length === 0) {
      throw new AppError(409, 'no_applicants', 'Extract the applicants for this case first.');
    }

    const read = await this.readPages(docs);
    const prompt = buildPrompt(applicants, read.labels);
    const result = await this.ai.parseImages(
      MODEL,
      SYSTEM_PROMPT,
      prompt,
      read.images,
      'high',
      creditScoreSchema,
    );
    // Save the cost first: the call is paid even if the result is rejected below.
    await this.repository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    const updates = this.buildUpdates(result.data.credit_scores, applicants);

    await this.repository.updateCreditScores(updates);
    return this.repository.listApplications(caseId);
  }

  // Every page becomes a PNG because the bureau PDFs have an unusable text layer.
  private async readPages(docs: UploadedDoc[]): Promise<ReadPagesResult> {
    const images: Uint8Array[] = [];
    const labels: string[] = [];

    for (let index = 0; index < docs.length; index++) {
      const doc = docs[index];
      const docNumber = index + 1;
      if (!isPdf(doc) && !isImage(doc)) throw unsupportedFile(doc.filename);

      if (isPdf(doc)) {
        const pages = await this.readPdfPages(doc);
        for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
          images.push(pages[pageIndex]);
          labels.push(`Document ${docNumber} (${doc.filename}) page ${pageIndex + 1}`);
        }
        continue;
      }

      images.push(await this.readImagePage(doc));
      labels.push(`Document ${docNumber} (${doc.filename})`);
    }

    if (images.length > MAX_PAGES) {
      throw new AppError(
        413,
        'too_many_pages',
        `The documents have more than ${MAX_PAGES} pages. Upload fewer files.`,
      );
    }
    return { images, labels };
  }

  private async readPdfPages(doc: UploadedDoc): Promise<Uint8Array[]> {
    try {
      return await renderPdfPagesToPng(doc.bytes);
    } catch {
      throw unreadableFile(doc.filename);
    }
  }

  private async readImagePage(doc: UploadedDoc): Promise<Uint8Array> {
    try {
      return await imageToPng(doc);
    } catch {
      throw unreadableFile(doc.filename);
    }
  }

  private buildUpdates(
    entries: CreditScoreEntry[],
    applicants: Application[],
  ): CreditScoreUpdate[] {
    if (entries.length === 0) {
      throw new AppError(
        422,
        'no_credit_score_found',
        'No credit score was found in the documents.',
      );
    }

    const updates: CreditScoreUpdate[] = [];
    const usedApplicationIds: string[] = [];

    for (const entry of entries) {
      const name = entry.applicant_name.trim();
      const score = entry.credit_score;
      const applicant = matchApplicant(name, applicants);

      if (!Number.isInteger(score) || score < MIN_CREDIT_SCORE || score > MAX_CREDIT_SCORE) {
        throw invalidScore(score, name);
      }

      if (containsId(usedApplicationIds, applicant.applicationId)) {
        throw new AppError(422, 'duplicate_applicant', `${name} has more than one credit score.`);
      }

      usedApplicationIds.push(applicant.applicationId);
      updates.push({ applicationId: applicant.applicationId, creditScore: score });
    }

    return updates;
  }
}
