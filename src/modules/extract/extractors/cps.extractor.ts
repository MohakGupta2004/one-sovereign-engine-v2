import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient, AiResult } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Application, AssignmentRole, Property } from '../../../generated/prisma/client';
import type { ExtractRepository } from '../extract.repository';
import type { CaseUpdateData } from '../extract.schemas';
import type { PropertyRepository } from '../property.repository';
import { findApplicant } from './applicant-matcher';
import {
  type UploadedDoc,
  addFirstPageToPdf,
  getAllPagesText,
  isImage,
  isPdf,
  unreadableFile,
  unsupportedFile,
} from './base.extractor';
import type { Extractor } from './extractor';
import { addPagesOrRender, checkAiFileSize, requireCaseDocsAndAi } from './universal.extractor';

const MODEL = 'gpt-5.4-mini';

const MAX_PAGES = 40;

// A scanned page can still carry a short e-signature stamp ("Authentisign ID: ..."), so a real
// text page must have much more text than that. A CPS form page has thousands of characters.
const MIN_PAGE_TEXT_LENGTH = 300;

const SYSTEM_PROMPT = `You read Contracts of Purchase and Sale (CPS) for residential real estate in British Columbia, Canada, for a mortgage case.
The uploaded files can hold one contract or several (for example one per property), plus addenda, amendments and counter-offers.
Return one entry per property that has a contract:
- property_number: the number of the matching property from the list of properties on this case. Match on the civic address of the property being bought (unit number, street, city). Use the number only, for example 1.
- purchase_price: the purchase price exactly as stated, as a number without currency symbols or commas. If an addendum, amendment or accepted counter-offer changes the price, use the latest agreed price.
- deposits: every deposit amount the buyer pays toward this purchase, as numbers without currency symbols or commas (for example an initial deposit and a further deposit are two entries). If an addendum changes a deposit, use the latest agreed amount. Empty list if no deposit is stated.
- completion_date: the Completion Date of the contract (the day the sale completes) in YYYY-MM-DD format. If an addendum, amendment or accepted counter-offer changes it, use the latest agreed date. Use null if no completion date is stated.
- subject_removal_date: the date by which the buyer must remove their subjects (conditions), in YYYY-MM-DD format. Use the latest agreed date if it was extended. Use null if not stated.
- purchaser_company: the buyer's legal name when the buyer is a company (Ltd., Inc., Corp., Holdings, limited partnership and so on). Use null when the buyers are people.
Also return, once for all the files:
- assignors: when the files include an assignment agreement (the original buyer assigns the contract to a new buyer), the full name of every assignor, the original buyer who assigns the contract, exactly as written. Empty list when there is no assignment agreement.
- assignees: the full name of every assignee, the new buyer who takes the contract over, exactly as written. Empty list when there is no assignment agreement. A person can be both an assignor and an assignee: then list them in both.
BC contracts print the Completion, Possession and Adjustment dates next to each other, plus offer, acceptance and subject-removal dates; never use any date except the Completion Date as completion_date.
Form-style contracts print labels and filled-in values in separate places, so a value can be far from its label: match each value to its label before using it.
Never use the MLS number, PID, postal code, licence or brokerage numbers, dates or any other reference number as a price or deposit.
If you cannot tell which value is the purchase price, use null. Never add numbers together, never calculate, never invent or guess values. Only include contracts for properties in the list.`;

const cpsSchema = z.object({
  contracts: z.array(
    z.object({
      property_number: z.number().int(),
      purchase_price: z.number().nullable(),
      deposits: z.array(z.number()),
      completion_date: z.string().nullable(),
      subject_removal_date: z.string().nullable(),
      purchaser_company: z.string().nullable(),
    }),
  ),
  assignors: z.array(z.string()),
  assignees: z.array(z.string()),
});

type CpsRead = z.infer<typeof cpsSchema>;
type CpsContract = CpsRead['contracts'][number];

type ReadDocumentResult = { texts: string[]; scannedLabels: string[]; pageCount: number };

type ReadDocumentsResult = {
  texts: string[];
  scannedLabels: string[];
  merged: PDFDocument;
};

type PropertyUpdate = { propertyId: string; purchasePrice: number; depositGiven: number };

type CpsUpdates = {
  updates: PropertyUpdate[];
  completionDate: Date | null;
  subjectRemovalDate: Date | null;
  companyName: string | null;
};

const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;

// Null when the value is not a real YYYY-MM-DD date.
function parseDate(value: string): Date | null {
  if (!DATE_FORMAT.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  return date;
}

function parseCompletionDate(value: string, address: string): Date {
  const date = parseDate(value);
  if (date === null) {
    throw new AppError(
      422,
      'invalid_completion_date',
      `Completion date ${value} for ${address} is not a valid date.`,
    );
  }
  return date;
}

function isTextPage(text: string): boolean {
  return text.length >= MIN_PAGE_TEXT_LENGTH;
}

function buildPrompt(properties: Property[], texts: string[], scannedLabels: string[]): string {
  let prompt = 'Properties on this case:';
  for (let index = 0; index < properties.length; index++) {
    prompt += `\nProperty ${index + 1} = ${properties[index].proposedAddress}`;
  }

  // The attached PDF merges only the scanned pages, so say where each page came from.
  if (scannedLabels.length > 0) {
    prompt += '\n\nPages of the attached PDF:';
    for (let index = 0; index < scannedLabels.length; index++) {
      prompt += `\nPage ${index + 1} = ${scannedLabels[index]}`;
    }
  }

  if (texts.length > 0) {
    prompt += '\n\nText layer of the pages (includes typed values of fillable form fields):';
  }
  for (const text of texts) {
    prompt += `\n\n${text}`;
  }
  return prompt;
}

// An assignor's role wins: someone who assigns the contract and is also named among those taking it
// over is the assignor. Null when the agreement does not name them.
function roleFromAgreement(
  applicant: Application,
  applicants: Application[],
  assignors: string[],
  assignees: string[],
): AssignmentRole | null {
  const named = (names: string[]) =>
    names.some((name) =>
      findApplicant(name, applicants).some(
        (match) => match.applicationId === applicant.applicationId,
      ),
    );
  if (named(assignors)) return 'ASSIGNOR';
  if (named(assignees)) return 'ASSIGNEE';
  return null;
}

// Check every contract before writing anything, so one bad contract saves nothing.
function buildUpdates(contracts: CpsContract[], properties: Property[]): CpsUpdates {
  if (contracts.length === 0) {
    throw new AppError(
      422,
      'no_purchase_price_found',
      'No purchase price was found in the documents.',
    );
  }

  const updates: PropertyUpdate[] = [];
  const usedNumbers: number[] = [];
  let completionDate: Date | null = null;
  let subjectRemovalDate: Date | null = null;
  let companyName: string | null = null;

  for (const contract of contracts) {
    const number = contract.property_number;
    if (number < 1 || number > properties.length) {
      throw new AppError(
        422,
        'unknown_property',
        'The contract is for a property that is not on this case.',
      );
    }

    const property = properties[number - 1];
    if (usedNumbers.includes(number)) {
      throw new AppError(
        422,
        'duplicate_property',
        `More than one contract was found for ${property.proposedAddress}.`,
      );
    }
    usedNumbers.push(number);

    const purchasePrice = contract.purchase_price;
    if (purchasePrice === null || purchasePrice <= 0) {
      throw new AppError(
        422,
        'no_purchase_price_found',
        'No purchase price was found in the documents.',
      );
    }

    let depositGiven = 0;
    for (const deposit of contract.deposits) {
      if (deposit < 0) {
        throw new AppError(
          422,
          'invalid_deposit',
          `Deposit ${deposit} for ${property.proposedAddress} is negative.`,
        );
      }
      depositGiven += deposit;
    }

    if (depositGiven > purchasePrice) {
      throw new AppError(
        422,
        'invalid_deposit',
        `Deposit ${depositGiven} for ${property.proposedAddress} is more than the purchase price ${purchasePrice}.`,
      );
    }

    if (contract.completion_date !== null) {
      const date = parseCompletionDate(contract.completion_date, property.proposedAddress);
      // The earliest closing is when financing is first needed.
      if (completionDate === null || date < completionDate) completionDate = date;
    }

    // An extra detail: an unreadable date is skipped, it never fails the contract.
    if (contract.subject_removal_date) {
      const date = parseDate(contract.subject_removal_date);
      if (date !== null && (subjectRemovalDate === null || date < subjectRemovalDate)) {
        subjectRemovalDate = date;
      }
    }
    if (contract.purchaser_company?.trim()) companyName = contract.purchaser_company.trim();

    updates.push({ propertyId: property.propertyId, purchasePrice, depositGiven });
  }

  return { updates, completionDate, subjectRemovalDate, companyName };
}

export class CpsExtractor implements Extractor<Property[]> {
  fieldName = 'cps';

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
    const { caseRow, ai } = await requireCaseDocsAndAi(
      this.extractRepository,
      caseId,
      docs,
      this.ai,
    );

    if (caseRow.transactionType === 'REFINANCE') {
      throw new AppError(
        409,
        'cps_not_used_for_refinance',
        'A refinance case has no contract of purchase and sale.',
      );
    }

    const properties = await this.propertyRepository.listByCase(caseId);
    if (properties.length === 0) {
      throw new AppError(409, 'no_properties', 'Extract the appraisal for this case first.');
    }

    const read = await this.readDocuments(docs);
    const prompt = buildPrompt(properties, read.texts, read.scannedLabels);
    const result = await this.readContracts(ai, caseId, prompt, read.merged, read.scannedLabels);

    const { updates, completionDate, subjectRemovalDate, companyName } = buildUpdates(
      result.contracts,
      properties,
    );
    for (const update of updates) {
      await this.propertyRepository.update(update.propertyId, {
        purchasePrice: update.purchasePrice,
        depositGiven: update.depositGiven,
      });
    }
    const caseData: CaseUpdateData = {};
    if (completionDate !== null) caseData.completionDate = completionDate;
    if (subjectRemovalDate !== null) caseData.subjectRemovalDate = subjectRemovalDate;
    // A name the broker typed is never replaced.
    if (companyName !== null && !caseRow.companyName) caseData.companyName = companyName;
    if (Object.keys(caseData).length > 0) {
      await this.extractRepository.updateCase(caseId, caseData);
    }
    if (caseRow.purchaseType === 'ASSIGNMENT') {
      await this.saveRoles(caseId, result.assignors, result.assignees);
    }
    return this.propertyRepository.listByCase(caseId);
  }

  // On an assignment, who assigns the contract and who takes it over is in the assignment
  // agreement, filed with the contract. It fills each applicant's role that is still empty: a role
  // already read or set by the broker is kept.
  private async saveRoles(caseId: string, assignors: string[], assignees: string[]) {
    const applicants = await this.extractRepository.listApplications(caseId);
    for (const applicant of applicants) {
      if (applicant.assignmentRole !== null) continue;
      const role = roleFromAgreement(applicant, applicants, assignors, assignees);
      if (role !== null)
        await this.extractRepository.updateApplication(applicant.applicationId, {
          assignmentRole: role,
        });
    }
  }

  private async readDocuments(docs: UploadedDoc[]): Promise<ReadDocumentsResult> {
    const texts: string[] = [];
    const scannedLabels: string[] = [];
    const merged = await PDFDocument.create();
    let pageCount = 0;

    for (let index = 0; index < docs.length; index++) {
      const result = await this.readDocument(merged, docs[index], index + 1);
      for (const text of result.texts) texts.push(text);
      for (const label of result.scannedLabels) scannedLabels.push(label);
      pageCount += result.pageCount;
    }

    if (pageCount > MAX_PAGES) {
      throw new AppError(
        413,
        'too_many_pages',
        `The documents have more than ${MAX_PAGES} pages. Upload fewer files.`,
      );
    }

    return { texts, scannedLabels, merged };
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
      return {
        texts: [],
        scannedLabels: [`Document ${docNumber} (${doc.filename})`],
        pageCount: 1,
      };
    }

    let pages: string[];
    try {
      pages = await getAllPagesText(doc.bytes);
    } catch {
      throw unreadableFile(doc.filename);
    }

    const texts: string[] = [];
    const scannedLabels: string[] = [];

    for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
      const text = pages[pageIndex];
      const label = `Document ${docNumber} (${doc.filename}) page ${pageIndex + 1}`;

      if (isTextPage(text)) {
        texts.push(`${label}:\n${text}`);
        continue;
      }

      // A page with no text layer must be sent as an image to the vision call.
      try {
        await addPagesOrRender(merged, doc, [pageIndex]);
      } catch {
        throw unreadableFile(doc.filename);
      }
      scannedLabels.push(label);
    }

    return { texts, scannedLabels, pageCount: pages.length };
  }

  private async readContracts(
    ai: AiClient,
    caseId: string,
    prompt: string,
    merged: PDFDocument,
    scannedLabels: string[],
  ): Promise<CpsRead> {
    let result: AiResult<CpsRead>;

    if (scannedLabels.length === 0) {
      result = await ai.parseText(MODEL, SYSTEM_PROMPT, prompt, cpsSchema);
    } else {
      const pdfBytes = await merged.save();
      checkAiFileSize(pdfBytes);
      const file = {
        bytes: pdfBytes,
        filename: 'cps-scanned-pages.pdf',
        mimeType: 'application/pdf',
      };
      result = await ai.parseFile(MODEL, SYSTEM_PROMPT, prompt, file, cpsSchema);
    }

    // Save the cost first: the call is paid even if the result is rejected below.
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, result.usage));
    return result.data;
  }
}
