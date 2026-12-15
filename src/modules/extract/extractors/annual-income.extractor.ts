import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import { type Application, Prisma } from '../../../generated/prisma/client';
import type { AnnualIncomeUpdate, ExtractRepository } from '../extract.repository';
import { matchApplicant } from './applicant-matcher';
import { type UploadedDoc, hasEnoughText } from './base.extractor';
import type { Extractor } from './extractor';
import { readSelectedPages, requireCaseDocsAndAi } from './universal.extractor';

const MODEL = 'gpt-5.4-mini';

const MAX_PAGES_PER_DOC = 12;
const FALLBACK_PAGES = 4;
// Fits Decimal(14,2).
const MAX_ANNUAL_INCOME = 999_999_999_999;

// Lowercase phrases matched against the lowercased page text.
const KEYWORDS = [
  'total income',
  '15000',
  'line 150',
  'revenu total',
  'notice of assessment',
  'avis de cotisation',
  // Identification page of every T1 in a bundled PDF: name + tax year live there.
  'income tax and benefit return',
  'identification',
];

const SYSTEM_PROMPT = `You read Canadian personal income tax documents for a mortgage case: T1 General income tax and benefit returns and CRA Notices of Assessment (NOA).
The attached PDF holds selected pages from one or more uploaded files. The files can belong to different people and different tax years.
Return one entry per document (one T1 return or one NOA):
- applicant_name: the taxpayer the document belongs to, written exactly as in the list of case applicants when it is one of them. If the taxpayer is not in the list, write the name as printed. Never use the spouse or common-law partner named on the T1; only the taxpayer (filer).
- document_type: T1 for a tax return, NOA for a Notice of Assessment.
- tax_year: the tax year the document is for (for example 2024), not the date it was printed or assessed.
- total_income: the amount on line 15000 "Total income" (line 150 before 2019, "Revenu total" in French), exactly as printed, as a number without currency symbols or commas. Never use net income (line 23600), taxable income (line 26000), or the spouse's income. Never calculate it yourself. Use null if line 15000 is not printed.
Form text may be out of order: match each amount to its line number and label using the page images.
If the same document appears twice, return it once. Do not invent people, years or amounts.`;

const incomeSchema = z.object({
  documents: z.array(
    z.object({
      applicant_name: z.string(),
      document_type: z.enum(['T1', 'NOA']),
      tax_year: z.number().int(),
      total_income: z.number().nullable(),
    }),
  ),
});

type IncomeEntry = z.infer<typeof incomeSchema>['documents'][number];

export type AnnualIncomeResult = {
  applicationId: string;
  name: string;
  annualIncome: Prisma.Decimal | null;
  taxYear: number | null;
};

type ChosenIncome = { applicationId: string; applicantName: string; entry: IncomeEntry };

type PageScore = { index: number; score: number };

// Number of distinct keywords found on the page.
function scorePage(text: string): number {
  const lowered = text.toLowerCase();

  let score = 0;
  for (const keyword of KEYWORDS) {
    if (lowered.includes(keyword)) score++;
  }
  return score;
}

// 0-based page indexes to send, ascending.
function selectPages(pageTexts: string[]): number[] {
  const pageCount = pageTexts.length;
  if (pageCount === 0) return [];

  let anyEnoughText = false;
  for (const text of pageTexts) {
    if (hasEnoughText(text)) {
      anyEnoughText = true;
      break;
    }
  }

  // A scanned document has no text to score, so send its first pages.
  if (!anyEnoughText) {
    const fallback: number[] = [];
    const count = Math.min(FALLBACK_PAGES, pageCount);
    for (let index = 0; index < count; index++) fallback.push(index);
    return fallback;
  }

  // The first page holds the taxpayer name and tax year on both T1 and NOA.
  const selected: number[] = [0];

  const scored: PageScore[] = [];
  for (let index = 1; index < pageCount; index++) {
    const score = scorePage(pageTexts[index]);
    if (score > 0) scored.push({ index, score });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.index - b.index;
  });

  for (const page of scored) {
    if (selected.length >= MAX_PAGES_PER_DOC) break;
    selected.push(page.index);
  }

  selected.sort((a, b) => a - b);
  return selected;
}

function buildPrompt(applicants: Application[], pageLabels: string[], texts: string[]): string {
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
    prompt += '\n\nText layer of the pages:';
  }
  for (const text of texts) {
    prompt += `\n\n${text}`;
  }
  return prompt;
}

function noIncomeFound() {
  return new AppError(422, 'no_income_found', 'No total income was found in the documents.');
}

function invalidIncome(income: number, name: string) {
  return new AppError(
    422,
    'invalid_annual_income',
    `Total income ${income} for ${name} is not a valid amount.`,
  );
}

// True when `entry` should replace `current` as the income of one applicant.
function isBetterEntry(entry: IncomeEntry, current: IncomeEntry): boolean {
  if (entry.tax_year !== current.tax_year) return entry.tax_year > current.tax_year;
  // The NOA is the figure assessed by the CRA.
  return entry.document_type === 'NOA' && current.document_type === 'T1';
}

function findChosen(chosen: ChosenIncome[], applicationId: string): ChosenIncome | null {
  for (const item of chosen) {
    if (item.applicationId === applicationId) return item;
  }
  return null;
}

// Throws before anything is saved, so one bad entry fails the whole request.
function chooseIncomes(entries: IncomeEntry[], applicants: Application[]): ChosenIncome[] {
  if (entries.length === 0) throw noIncomeFound();

  // Match every entry first, so a name that is not on the case is always reported.
  const matched: ChosenIncome[] = [];
  for (const entry of entries) {
    const applicant = matchApplicant(entry.applicant_name.trim(), applicants);
    matched.push({
      applicationId: applicant.applicationId,
      applicantName: applicant.name,
      entry,
    });
  }

  const chosen: ChosenIncome[] = [];
  for (const item of matched) {
    const income = item.entry.total_income;
    if (income === null) continue;

    if (!Number.isFinite(income) || Math.abs(income) > MAX_ANNUAL_INCOME) {
      throw invalidIncome(income, item.applicantName);
    }

    const current = findChosen(chosen, item.applicationId);
    if (!current) {
      chosen.push(item);
      continue;
    }
    if (isBetterEntry(item.entry, current.entry)) current.entry = item.entry;
  }

  if (chosen.length === 0) throw noIncomeFound();
  return chosen;
}

function buildUpdates(chosen: ChosenIncome[]): AnnualIncomeUpdate[] {
  const updates: AnnualIncomeUpdate[] = [];
  for (const item of chosen) {
    const income = item.entry.total_income;
    if (income === null) continue;
    updates.push({
      applicationId: item.applicationId,
      annualIncome: income,
      taxYear: item.entry.tax_year,
    });
  }
  return updates;
}

export class AnnualIncomeExtractor implements Extractor<AnnualIncomeResult[]> {
  fieldName = 'annual-incomes';

  private ai: AiClient | null;
  private repository: ExtractRepository;

  constructor(ai: AiClient | null, repository: ExtractRepository) {
    this.ai = ai;
    this.repository = repository;
  }

  async extract(caseId: string, docs: UploadedDoc[]): Promise<AnnualIncomeResult[]> {
    const { ai } = await requireCaseDocsAndAi(this.repository, caseId, docs, this.ai);

    const applicants = await this.repository.listApplications(caseId);
    if (applicants.length === 0) {
      throw new AppError(409, 'no_applicants', 'Extract the applicants for this case first.');
    }

    const read = await readSelectedPages(docs, selectPages);
    const prompt = buildPrompt(applicants, read.pageLabels, read.texts);

    const file = {
      bytes: read.pdfBytes,
      filename: 'income-documents.pdf',
      mimeType: 'application/pdf',
    };
    const result = await ai.parseFile(MODEL, SYSTEM_PROMPT, prompt, file, incomeSchema);
    // Save the cost first: the call is paid even if the result is rejected below.
    await this.repository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    const chosen = chooseIncomes(result.data.documents, applicants);
    const rows = await this.repository.updateAnnualIncomes(buildUpdates(chosen));

    const results: AnnualIncomeResult[] = [];
    for (const row of rows) {
      results.push({
        applicationId: row.applicationId,
        name: row.name,
        annualIncome: row.annualIncome,
        taxYear: row.taxYear,
      });
    }
    return results;
  }
}
