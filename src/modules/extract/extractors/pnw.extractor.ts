import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Application } from '../../../generated/prisma/client';
import { caseNotFound } from '../extract.errors';
import type { ExtractRepository } from '../extract.repository';
import type {
  FinancialRecordRepository,
  FinancialRecordView,
  NewFinancialRecord,
} from '../financial-record.repository';
import { containsId, matchApplicant } from './applicant-matcher';
import {
  MAX_AI_FILE_BYTES,
  type UploadedDoc,
  addFirstPageToPdf,
  addPagesToPdf,
  getAllPagesText,
  hasEnoughText,
  isImage,
  isPdf,
  unreadableFile,
  unsupportedFile,
} from './base.extractor';
import type { Extractor } from './extractor';

const MODEL = 'gpt-5.4-mini';

const SYSTEM_PROMPT = `You read Personal Net Worth (PNW) statements for a mortgage case.
The uploaded files can cover several people. Each statement has one total net worth figure.

A statement is COMBINED when the figure covers two or more people. Treat it as COMBINED if ANY of these is true:
- the form has a second person section such as "Spouse Name", "Co-applicant", "Co-borrower", "Partner" or "Joint applicant" that names someone;
- it is signed, or has signature lines, for more than one person;
- it says "joint", "combined", "our", "we" or "me/us" about the net worth.
A statement is INDIVIDUAL only when exactly one person is named on it and nobody else is listed as spouse, partner or co-applicant.

Form text may be out of order: filled-in values can appear far from their labels, often at the end of the page. Match each value to its label before deciding.

Return one entry per statement:
- net_worth_type: INDIVIDUAL or COMBINED, using the rules above.
- net_worth: the total net worth exactly as stated, as a number without currency symbols or commas. Do not calculate it yourself. Use null if no total is stated.
- applicant_names: full name of every person on the statement, including the spouse or co-applicant for COMBINED. Put the main or first-named person first.
If the same statement appears in several files, return it once. Each person appears in at most one entry.
Use the list of case applicants to spell names correctly, but only include people the documents actually name. Do not invent people.`;

const pnwSchema = z.object({
  statements: z.array(
    z.object({
      net_worth_type: z.enum(['INDIVIDUAL', 'COMBINED']),
      net_worth: z.number().nullable(),
      applicant_names: z.array(z.string()),
    }),
  ),
});

type PnwStatement = z.infer<typeof pnwSchema>['statements'][number];

// pageLabels: one label per page added to the merged PDF, in order.
type ReadDocumentResult = { texts: string[]; pageLabels: string[] };

type ReadDocumentsResult = { texts: string[]; pageLabels: string[]; pdfBytes: Uint8Array };

function buildPrompt(applicants: Application[], texts: string[], pageLabels: string[]): string {
  let prompt = 'Applicants on this case:';
  for (const applicant of applicants) {
    prompt += `\n${applicant.name}`;
  }

  // The attached PDF merges pages from many files, so say where each page came from.
  prompt += '\n\nPages of the attached PDF:';
  for (let index = 0; index < pageLabels.length; index++) {
    prompt += `\nPage ${index + 1} = ${pageLabels[index]}`;
  }

  if (texts.length > 0) {
    prompt += '\n\nText layer of the pages (includes typed values of fillable form fields):';
  }
  for (const text of texts) {
    prompt += `\n\n${text}`;
  }
  return prompt;
}

export class PnwExtractor implements Extractor<FinancialRecordView[]> {
  fieldName = 'pnw';

  private ai: AiClient | null;
  private extractRepository: ExtractRepository;
  private financialRecordRepository: FinancialRecordRepository;

  constructor(
    ai: AiClient | null,
    extractRepository: ExtractRepository,
    financialRecordRepository: FinancialRecordRepository,
  ) {
    this.ai = ai;
    this.extractRepository = extractRepository;
    this.financialRecordRepository = financialRecordRepository;
  }

  async extract(caseId: string, docs: UploadedDoc[]): Promise<FinancialRecordView[]> {
    const caseRow = await this.extractRepository.findCase(caseId);
    if (!caseRow) throw caseNotFound();

    if (docs.length === 0) {
      throw new AppError(400, 'no_files', 'No files were uploaded.');
    }

    if (!this.ai) {
      throw new AppError(503, 'ai_unavailable', 'AI extraction is not configured.');
    }

    // Fetch the applicants once: the prompt, name matching and saving all use them.
    const applicants = await this.extractRepository.listApplications(caseId);
    if (applicants.length === 0) {
      throw new AppError(409, 'no_applicants', 'Extract the applicants for this case first.');
    }

    const read = await this.readDocuments(docs);
    const prompt = buildPrompt(applicants, read.texts, read.pageLabels);
    const statements = await this.readStatements(this.ai, caseId, prompt, read.pdfBytes);

    if (statements.length === 0) {
      throw new AppError(422, 'no_net_worth_found', 'No net worth was found in the documents.');
    }

    const records = this.buildRecords(statements, applicants);

    const applicantIds: string[] = [];
    for (const applicant of applicants) applicantIds.push(applicant.applicationId);
    return this.financialRecordRepository.replaceForCase(applicantIds, records);
  }

  // Every page goes into one PDF so the model sees the form layout: in the text layer alone,
  // filled-in values (like the spouse name) often end up far from their labels.
  private async readDocuments(docs: UploadedDoc[]): Promise<ReadDocumentsResult> {
    const texts: string[] = [];
    const pageLabels: string[] = [];
    const merged = await PDFDocument.create();

    for (let index = 0; index < docs.length; index++) {
      const result = await this.readDocument(merged, docs[index], index + 1);
      for (const text of result.texts) texts.push(text);
      for (const label of result.pageLabels) pageLabels.push(label);
    }

    const pdfBytes = await merged.save();
    if (pdfBytes.length > MAX_AI_FILE_BYTES) {
      throw new AppError(
        413,
        'files_too_large',
        'The documents are too large to analyse in one request. Upload fewer or smaller files.',
      );
    }
    return { texts, pageLabels, pdfBytes };
  }

  private async readDocument(
    merged: PDFDocument,
    doc: UploadedDoc,
    docNumber: number,
  ): Promise<ReadDocumentResult> {
    if (!isPdf(doc) && !isImage(doc)) throw unsupportedFile(doc.filename);

    if (isImage(doc)) {
      try {
        await addFirstPageToPdf(merged, doc);
      } catch {
        throw unreadableFile(doc.filename);
      }
      return { texts: [], pageLabels: [`Document ${docNumber} (${doc.filename})`] };
    }

    let pages: string[];
    try {
      pages = await getAllPagesText(doc.bytes);
    } catch {
      throw unreadableFile(doc.filename);
    }

    const texts: string[] = [];
    const pageLabels: string[] = [];
    const pageIndexes: number[] = [];
    for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
      const text = pages[pageIndex];
      const label = `Document ${docNumber} (${doc.filename}) page ${pageIndex + 1}`;
      pageLabels.push(label);
      pageIndexes.push(pageIndex);
      if (hasEnoughText(text)) texts.push(`${label}:\n${text}`);
    }

    try {
      await addPagesToPdf(merged, doc, pageIndexes);
    } catch {
      throw unreadableFile(doc.filename);
    }
    return { texts, pageLabels };
  }

  private async readStatements(
    ai: AiClient,
    caseId: string,
    prompt: string,
    pdfBytes: Uint8Array,
  ): Promise<PnwStatement[]> {
    const file = { bytes: pdfBytes, filename: 'pnw-documents.pdf', mimeType: 'application/pdf' };
    const result = await ai.parseFile(MODEL, SYSTEM_PROMPT, prompt, file, pnwSchema);
    // Save the cost first: the call is paid even if the result is rejected below.
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, result.usage));
    return result.data.statements;
  }

  private buildRecords(
    statements: PnwStatement[],
    applicants: Application[],
  ): NewFinancialRecord[] {
    const records: NewFinancialRecord[] = [];
    const usedApplicationIds: string[] = [];

    for (const statement of statements) {
      const names: string[] = [];
      for (const rawName of statement.applicant_names) {
        const name = rawName.trim();
        if (name.length > 0) names.push(name);
      }

      if (statement.net_worth_type === 'INDIVIDUAL' && names.length !== 1) {
        throw new AppError(
          422,
          'invalid_statement',
          'An individual net worth statement must name exactly one applicant.',
        );
      }
      if (statement.net_worth_type === 'COMBINED' && names.length < 2) {
        throw new AppError(
          422,
          'invalid_statement',
          'A combined net worth statement must name at least two applicants.',
        );
      }

      const matched: Application[] = [];
      for (const name of names) {
        const applicant = matchApplicant(name, applicants);
        if (containsId(usedApplicationIds, applicant.applicationId)) {
          throw new AppError(
            422,
            'duplicate_applicant',
            `${name} appears in more than one net worth statement.`,
          );
        }

        usedApplicationIds.push(applicant.applicationId);
        matched.push(applicant);
      }

      const secondaryApplicantIds: string[] = [];
      for (let index = 1; index < matched.length; index++) {
        secondaryApplicantIds.push(matched[index].applicationId);
      }

      records.push({
        applicationId: matched[0].applicationId,
        netWorthType: statement.net_worth_type,
        netWorth: statement.net_worth,
        secondaryApplicantIds,
      });
    }

    return records;
  }
}
