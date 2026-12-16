import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Property } from '../../../generated/prisma/client';
import type { ExtractRepository } from '../extract.repository';
import { type NewProperty, type PropertyRepository, VALUATION_TBC } from '../property.repository';
import { type UploadedDoc, hasEnoughText } from './base.extractor';
import type { Extractor } from './extractor';
import { readSelectedPages, requireCaseDocsAndAi } from './universal.extractor';

const MODEL = 'gpt-5.4-mini';

const FIRST_PAGES = 3;
const MAX_PAGES_PER_DOC = 10;
const FALLBACK_PAGES = 6;

// Lowercase phrases, matched against the lowercased page text.
const KEYWORDS = [
  'located at',
  'property address',
  'subject property address',
  'municipal address',
  'civic address',
  'legal description',
  'legally described',
  'parcel identifier',
  'strata lot',
  'strata plan',
];

// Matched case-sensitive as a whole word, because "pid" is inside "rapid", "rapidly".
const WORD_KEYWORDS = ['PID'];

const SYSTEM_PROMPT = `You read real estate appraisal reports (British Columbia, Canada) for a mortgage case.
The attached PDF holds selected pages from one or more uploaded files. Usually all files describe ONE subject property; sometimes there are several subject properties.
Return one entry per distinct subject property. If the same property appears in several files or pages, return it once.

- proposed_address: the civic (street) address of the SUBJECT property, as printed, including unit number, city and province when printed (for example "Unit 114 - 11786 River Road, Richmond, BC"). Look for "Located at", "Property Address", "Subject Property" and the subject section of the report.
- legal_description: the legal description of the SUBJECT property as printed (for example "Strata Lot 56 Section 24 Block 5 North Range 6 West New Westminster District Strata Plan LMS790"), usually near "Legal Description", "Legally Described" or the PID. Only the description itself: leave out the PID, roll or folio numbers, assessment values and form labels. Form text can repeat a label next to its value (for example "Plan Plan LMP19474"): write the word once ("Plan LMP19474"). Use null if not printed.
- pid: the Parcel Identifier (PID) of the SUBJECT property in the form 123-456-789. Use null if not printed.
- appraised_value: the final appraised market value of the SUBJECT property as a number without currency symbols or commas. Use null if not printed. Never use a comparable sale price, assessed value or purchase price.

Only the subject property counts. Never use the address of the appraiser, the appraisal firm, the client, the lender, the borrower or any comparable sale or listing.
Form-style reports print labels and filled-in values in separate places, so the text layer can put a value far from its label: use the page images to match each value to its label.
Text left over from another report can appear in cover letters; prefer the subject property section when they disagree.
Copy text as printed. Never invent or guess values.`;

const appraisalSchema = z.object({
  properties: z.array(
    z.object({
      proposed_address: z.string().nullable(),
      legal_description: z.string().nullable(),
      pid: z.string().nullable(),
      appraised_value: z.number().nullable(),
    }),
  ),
});

type AppraisalEntry = z.infer<typeof appraisalSchema>['properties'][number];

type PageScore = { index: number; score: number };

function isLetter(char: string): boolean {
  if (char >= 'a' && char <= 'z') return true;
  return char >= 'A' && char <= 'Z';
}

// True when `word` occurs with no letter right before or right after it.
function containsWord(text: string, word: string): boolean {
  let start = text.indexOf(word);

  while (start !== -1) {
    const beforeIndex = start - 1;
    const afterIndex = start + word.length;
    const beforeOk = beforeIndex < 0 || !isLetter(text[beforeIndex]);
    const afterOk = afterIndex >= text.length || !isLetter(text[afterIndex]);
    if (beforeOk && afterOk) return true;

    start = text.indexOf(word, start + 1);
  }
  return false;
}

// Number of distinct keywords from both lists found on the page.
function scorePage(text: string): number {
  const lowered = text.toLowerCase();

  let score = 0;
  for (const keyword of KEYWORDS) {
    if (lowered.includes(keyword)) score++;
  }
  for (const keyword of WORD_KEYWORDS) {
    if (containsWord(text, keyword)) score++;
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

  const selected: number[] = [];
  const chosen: boolean[] = [];
  for (let index = 0; index < pageCount; index++) chosen.push(false);

  const firstCount = Math.min(FIRST_PAGES, pageCount);
  for (let index = 0; index < firstCount; index++) {
    selected.push(index);
    chosen[index] = true;
  }

  const scored: PageScore[] = [];
  for (let index = FIRST_PAGES; index < pageCount; index++) {
    const score = scorePage(pageTexts[index]);
    if (score > 0) scored.push({ index, score });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.index - b.index;
  });

  for (const page of scored) {
    if (selected.length >= MAX_PAGES_PER_DOC) break;
    if (chosen[page.index]) continue;
    selected.push(page.index);
    chosen[page.index] = true;
  }

  selected.sort((a, b) => a - b);
  return selected;
}

function buildPrompt(pageLabels: string[], texts: string[]): string {
  // The attached PDF merges pages from many files, so say where each page came from.
  let prompt = 'Pages of the attached PDF:';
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

function buildLegalAddress(legalDescription: string | null, pid: string | null): string | null {
  let description = '';
  if (legalDescription !== null) description = legalDescription.trim();

  let identifier = '';
  if (pid !== null) identifier = pid.trim();

  if (description.length > 0 && identifier.length > 0) {
    if (description.includes(identifier)) return description;
    return `${description}, PID ${identifier}`;
  }
  if (description.length > 0) return description;
  if (identifier.length > 0) return `PID ${identifier}`;
  return null;
}

function buildProperties(entries: AppraisalEntry[]): NewProperty[] {
  const rows: NewProperty[] = [];

  for (const entry of entries) {
    let proposedAddress = '';
    if (entry.proposed_address !== null) proposedAddress = entry.proposed_address.trim();
    if (proposedAddress.length === 0) continue;

    let valuation = VALUATION_TBC;
    if (entry.appraised_value !== null && entry.appraised_value > 0) {
      valuation = String(entry.appraised_value);
    }

    rows.push({
      proposedAddress,
      legalAddress: buildLegalAddress(entry.legal_description, entry.pid),
      purchasePrice: null,
      depositGiven: null,
      valuation,
    });
  }

  return rows;
}

// replaceForCase deletes the rows, so copy the CPS values of properties that keep the same address.
// The valuation is fresh from this report, so it is never copied from the old rows.
function keepPurchaseValues(rows: NewProperty[], existing: Property[]): NewProperty[] {
  for (const row of rows) {
    const address = row.proposedAddress.trim().toLowerCase();

    for (const old of existing) {
      if (old.proposedAddress.trim().toLowerCase() !== address) continue;
      row.purchasePrice = old.purchasePrice;
      row.depositGiven = old.depositGiven;
      break;
    }
  }

  return rows;
}

export class AppraisalExtractor implements Extractor<Property[]> {
  fieldName = 'appraisal';

  private ai: AiClient | null;
  private extractRepository: ExtractRepository;
  private propertyRepository: PropertyRepository;

  constructor(
    ai: AiClient | null,
    extractRepository: ExtractRepository,
    propertyRepository: PropertyRepository,
  ) {
    this.ai = ai;
    this.extractRepository = extractRepository;
    this.propertyRepository = propertyRepository;
  }

  async extract(caseId: string, docs: UploadedDoc[]): Promise<Property[]> {
    const { ai } = await requireCaseDocsAndAi(this.extractRepository, caseId, docs, this.ai);

    const read = await readSelectedPages(docs, selectPages);
    const prompt = buildPrompt(read.pageLabels, read.texts);

    const file = {
      bytes: read.pdfBytes,
      filename: 'appraisal-pages.pdf',
      mimeType: 'application/pdf',
    };
    const result = await ai.parseFile(MODEL, SYSTEM_PROMPT, prompt, file, appraisalSchema);
    // Save the cost first: the call is paid even if the result is rejected below.
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    const existing = await this.propertyRepository.listByCase(caseId);
    const rows = keepPurchaseValues(buildProperties(result.data.properties), existing);
    if (rows.length === 0) {
      throw new AppError(
        422,
        'no_address_found',
        'No property address was found in the appraisal.',
      );
    }

    return this.propertyRepository.replaceForCase(caseId, rows);
  }
}
