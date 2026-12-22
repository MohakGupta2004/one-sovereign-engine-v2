import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import { Prisma, type Property } from '../../../generated/prisma/client';
import type { ExtractRepository } from '../extract.repository';
import { mortgageListSchema } from '../extract.schemas';
import { type NewProperty, type PropertyRepository, VALUATION_TBC } from '../property.repository';
import { type UploadedDoc, hasEnoughText } from './base.extractor';
import type { Extractor } from './extractor';
import { readSelectedPages, requireCaseDocsAndAi } from './universal.extractor';

const MODEL = 'gpt-5.4-mini';

const FIRST_PAGES = 3;
const MAX_PAGES_PER_DOC = 10;
const FALLBACK_PAGES = 6;
// Extra pages on top of the address and legal description pages, for the values and the details.
const MAX_VALUE_PAGES = 3;
const MAX_DETAIL_PAGES = 3;

const SQFT_PER_ACRE = 43560;
const SQFT_PER_SQM = 10.7639;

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

// Scored on their own, so the pages that repeat many physical details can't push them out.
const VALUE_KEYWORDS = [
  'as if complete',
  'as-if complete',
  'as complete',
  'upon completion',
  'land value',
  'value of land',
  'as is value',
  'appraised by',
  'appraisal company',
];
const VALUE_WORD_KEYWORDS = ['GST'];
// Comparable sale grids repeat these, and must not push out the address pages.
const DETAIL_KEYWORDS = [
  'year built',
  'effective age',
  'site area',
  'site size',
  'lot size',
  'living area',
  'floor area',
  'bedrooms',
  'bathrooms',
];

const SYSTEM_PROMPT = `You read real estate appraisal reports (British Columbia, Canada) for a mortgage case.
The attached PDF holds selected pages from one or more uploaded files. Usually all files describe ONE subject property; sometimes there are several subject properties.
Return one entry per distinct subject property. If the same property appears in several files or pages, return it once.

- proposed_address: the civic (street) address of the SUBJECT property, as printed, including unit number, city and province when printed (for example "Unit 114 - 11786 River Road, Richmond, BC"). Look for "Located at", "Property Address", "Subject Property" and the subject section of the report.
- legal_description: the legal description of the SUBJECT property as printed (for example "Strata Lot 56 Section 24 Block 5 North Range 6 West New Westminster District Strata Plan LMS790"), usually near "Legal Description", "Legally Described" or the PID. Only the description itself: leave out the PID, roll or folio numbers, assessment values and form labels. Form text can repeat a label next to its value (for example "Plan Plan LMP19474"): write the word once ("Plan LMP19474"). Use null if not printed.
- pid: the Parcel Identifier (PID) of the SUBJECT property in the form 123-456-789. Use null if not printed.
- appraised_value: the AS-IS market value of the SUBJECT property in its present state, as a number without currency symbols or commas. Use null if not printed. Never use a comparable sale price, assessed value, purchase price, as-completed value or land value.
- as_completed_value: the market value "as if complete" / "upon completion" of proposed construction or renovation. Use null if not printed.
- as_completed_includes_gst: true if the report says the as-completed value includes GST, false if it says it excludes GST, otherwise null.
- land_value: the value of the land alone (vacant site value). Use null if not printed.
- appraiser: the name of the appraisal company (not the client or lender). Use null if not printed.
- description: a short description of the SUBJECT property in the report's words, for example "Two storey detached house with basement suite". Use null if not printed.
- lot_size and lot_size_unit: the site area of the SUBJECT property as printed, and its unit: SQFT, ACRES or SQM. Both null if not printed.
- living_space and living_space_unit: the above-grade living or floor area of the SUBJECT property as printed, and its unit: SQFT or SQM. Both null if not printed.
- year_built: the year the SUBJECT building was built. Use null if not printed; never work it out from an age.
- bedrooms and bathrooms: counts for the SUBJECT property (bathrooms can be 2.5). Use null if not printed.
These three values are different fields: as-is value, as-completed value and land value. Never copy one into another.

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
      as_completed_value: z.number().nullable(),
      as_completed_includes_gst: z.boolean().nullable(),
      land_value: z.number().nullable(),
      appraiser: z.string().nullable(),
      description: z.string().nullable(),
      lot_size: z.number().nullable(),
      lot_size_unit: z.enum(['SQFT', 'ACRES', 'SQM']).nullable(),
      living_space: z.number().nullable(),
      living_space_unit: z.enum(['SQFT', 'SQM']).nullable(),
      year_built: z.number().int().nullable(),
      bedrooms: z.number().int().nullable(),
      bathrooms: z.number().nullable(),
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
function scorePage(text: string, keywords: string[], wordKeywords: string[]): number {
  const lowered = text.toLowerCase();

  let score = 0;
  for (const keyword of keywords) {
    if (lowered.includes(keyword)) score++;
  }
  for (const keyword of wordKeywords) {
    if (containsWord(text, keyword)) score++;
  }
  return score;
}

// Pages not chosen yet that mention a keyword, best first.
function rankPages(
  pageTexts: string[],
  chosen: boolean[],
  keywords: string[],
  wordKeywords: string[],
): PageScore[] {
  const scored: PageScore[] = [];
  for (let index = 0; index < pageTexts.length; index++) {
    if (chosen[index]) continue;
    const score = scorePage(pageTexts[index], keywords, wordKeywords);
    if (score > 0) scored.push({ index, score });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.index - b.index;
  });
  return scored;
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

  const addressPages = rankPages(pageTexts, chosen, KEYWORDS, WORD_KEYWORDS);
  for (const page of addressPages) {
    if (selected.length >= MAX_PAGES_PER_DOC) break;
    selected.push(page.index);
    chosen[page.index] = true;
  }

  const valuePages = rankPages(pageTexts, chosen, VALUE_KEYWORDS, VALUE_WORD_KEYWORDS);
  for (const page of valuePages.slice(0, MAX_VALUE_PAGES)) {
    selected.push(page.index);
    chosen[page.index] = true;
  }

  const detailPages = rankPages(pageTexts, chosen, DETAIL_KEYWORDS, []);
  for (const page of detailPages.slice(0, MAX_DETAIL_PAGES)) {
    selected.push(page.index);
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

// The AI returns null for what is not printed; zero or less is a misread.
function positiveOrNull(value: number | null): Prisma.Decimal | null {
  if (value === null || value <= 0) return null;
  return new Prisma.Decimal(value);
}

function toSquareFeet(value: number | null, unit: 'SQFT' | 'ACRES' | 'SQM' | null) {
  const area = positiveOrNull(value);
  if (area === null || unit === null) return null;
  if (unit === 'ACRES') return area.times(SQFT_PER_ACRE).toDecimalPlaces(2);
  if (unit === 'SQM') return area.times(SQFT_PER_SQM).toDecimalPlaces(2);
  return area;
}

function textOrNull(value: string | null): string | null {
  if (value === null || value.trim().length === 0) return null;
  return value.trim();
}

function countOrNull(value: number | null): number | null {
  if (value === null || value < 0) return null;
  return value;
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
      asCompletedValue: positiveOrNull(entry.as_completed_value),
      // The flag says nothing without the value it describes.
      asCompletedIncludesGst:
        positiveOrNull(entry.as_completed_value) === null ? null : entry.as_completed_includes_gst,
      landValue: positiveOrNull(entry.land_value),
      appraiser: textOrNull(entry.appraiser),
      description: textOrNull(entry.description),
      lotSize: toSquareFeet(entry.lot_size, entry.lot_size_unit),
      livingSpace: toSquareFeet(entry.living_space, entry.living_space_unit),
      yearBuilt: positiveOrNull(entry.year_built)?.toNumber() ?? null,
      bedrooms: countOrNull(entry.bedrooms),
      bathrooms: positiveOrNull(entry.bathrooms),
    });
  }

  return rows;
}

// Contract, rent and mortgage values come from other documents, so they are always copied.
// A detail this report does not print keeps its old value, which may have been typed by hand.
function keepOldValues(row: NewProperty, old: Property) {
  row.purchasePrice = old.purchasePrice;
  row.depositGiven = old.depositGiven;
  row.monthlyRent = old.monthlyRent;
  row.tenant = old.tenant;
  row.existingMortgages = mortgageListSchema.parse(old.existingMortgages);

  // The GST flag describes one as-completed value, so it is only kept together with that value.
  const newValue = row.asCompletedValue ?? null;
  const oldValue = old.asCompletedValue;
  const sameValue = newValue === null || (oldValue !== null && newValue.equals(oldValue));
  if (sameValue) row.asCompletedIncludesGst ??= old.asCompletedIncludesGst;
  row.asCompletedValue = newValue ?? oldValue;

  row.legalAddress ??= old.legalAddress;
  row.landValue ??= old.landValue;
  row.appraiser ??= old.appraiser;
  row.description ??= old.description;
  row.lotSize ??= old.lotSize;
  row.livingSpace ??= old.livingSpace;
  row.yearBuilt ??= old.yearBuilt;
  row.bedrooms ??= old.bedrooms;
  row.bathrooms ??= old.bathrooms;
}

function sameAddress(row: NewProperty, old: Property): boolean {
  return row.proposedAddress.trim().toLowerCase() === old.proposedAddress.trim().toLowerCase();
}

// replaceForCase deletes the rows, so copy the values of the properties that are still there.
function keepExistingValues(rows: NewProperty[], existing: Property[]): NewProperty[] {
  // One property before and after is the same one, however its address is written: a case from
  // the chat only has "City, Province" until its appraisal is read.
  const onlyOne = rows.length === 1 && existing.length === 1;

  for (const row of rows) {
    for (const old of existing) {
      const isSame = sameAddress(row, old);
      if (!isSame && !onlyOne) continue;
      keepOldValues(row, old);
      // On a chat case the old valuation is the borrower's own estimate, not an appraised value.
      if (isSame && row.valuation === VALUATION_TBC) row.valuation = old.valuation;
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
    const rows = keepExistingValues(buildProperties(result.data.properties), existing);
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
