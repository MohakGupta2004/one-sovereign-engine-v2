import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Property } from '../../../generated/prisma/client';
import type { ExtractRepository } from '../extract.repository';
import { type Mortgage, mortgageListSchema } from '../extract.schemas';
import type { PropertyRepository } from '../property.repository';
import type { UploadedDoc } from './base.extractor';
import type { Extractor } from './extractor';
import {
  buildPagesPrompt,
  listPropertiesForPrompt,
  matchProperty,
  readSelectedPages,
  requireCaseDocsAndAi,
  selectAllPages,
} from './universal.extractor';

const MODEL = 'gpt-5.4-mini';

const SYSTEM_PROMPT = `You read mortgage statements (Canada) for a mortgage case.
The uploaded files can cover several mortgages and several properties.
Return one entry per mortgage that is currently registered:
- property_number: the number of the matching property from the list of properties on this case, matched on the civic address of the mortgaged property. Use null if you cannot tell.
- position: FIRST, SECOND or OTHER. Use FIRST when the statement does not say and it is the only mortgage on the property.
- lender: the lender's name as printed. Use null if not printed.
- balance: the current outstanding principal balance as a number without currency symbols or commas. Use null if not printed. Never use the original amount or a payment amount.
If several statements are for the same mortgage, return it once with the latest balance.
Never calculate, invent or guess values.`;

const statementSchema = z.object({
  mortgages: z.array(
    z.object({
      property_number: z.number().int().nullable(),
      position: z.enum(['FIRST', 'SECOND', 'OTHER']),
      lender: z.string().nullable(),
      balance: z.number().nullable(),
    }),
  ),
});

type StatementEntry = z.infer<typeof statementSchema>['mortgages'][number];

type PropertyMortgages = { property: Property; mortgages: Mortgage[] };

function sameMortgage(a: Mortgage, b: Mortgage): boolean {
  if (a.position !== b.position) return false;
  const lenderA = (a.lender ?? '').trim().toLowerCase();
  const lenderB = (b.lender ?? '').trim().toLowerCase();
  return lenderA === lenderB;
}

// Whether it stays is the broker's choice, so it survives a new statement of the same mortgage.
function keepBrokerChoice(mortgage: Mortgage, existing: Mortgage[]) {
  for (const old of existing) {
    if (sameMortgage(old, mortgage)) {
      mortgage.staysInPlace = old.staysInPlace;
      return;
    }
  }
}

// Every entry is matched before anything is written, so one bad entry saves nothing.
function groupByProperty(entries: StatementEntry[], properties: Property[]): PropertyMortgages[] {
  const groups: PropertyMortgages[] = [];

  for (const entry of entries) {
    const property = matchProperty(entry.property_number, properties);

    let group = groups.find((item) => item.property.propertyId === property.propertyId);
    if (!group) {
      group = { property, mortgages: [] };
      groups.push(group);
    }

    let balance = entry.balance;
    if (balance !== null && balance < 0) balance = null;
    const mortgage: Mortgage = {
      position: entry.position,
      lender: entry.lender,
      balance,
      staysInPlace: null,
    };
    keepBrokerChoice(mortgage, mortgageListSchema.parse(property.existingMortgages));
    group.mortgages.push(mortgage);
  }

  return groups;
}

export class MortgageStatementExtractor implements Extractor<Property[]> {
  fieldName = 'mortgage-statements';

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

    const properties = await this.propertyRepository.listByCase(caseId);
    if (properties.length === 0) {
      throw new AppError(409, 'no_properties', 'Extract the appraisal for this case first.');
    }

    const read = await readSelectedPages(docs, selectAllPages);
    const prompt =
      listPropertiesForPrompt(properties) + '\n\n' + buildPagesPrompt(read.pageLabels, read.texts);
    const file = {
      bytes: read.pdfBytes,
      filename: 'mortgage-statements.pdf',
      mimeType: 'application/pdf',
    };
    const result = await ai.parseFile(MODEL, SYSTEM_PROMPT, prompt, file, statementSchema);
    // Save the cost first: the call is paid even if the result is rejected below.
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    if (result.data.mortgages.length === 0) {
      throw new AppError(422, 'no_mortgage_found', 'No mortgage was found in the documents.');
    }

    const groups = groupByProperty(result.data.mortgages, properties);
    for (const group of groups) {
      await this.propertyRepository.update(group.property.propertyId, {
        existingMortgages: group.mortgages,
      });
    }
    return this.propertyRepository.listByCase(caseId);
  }
}
