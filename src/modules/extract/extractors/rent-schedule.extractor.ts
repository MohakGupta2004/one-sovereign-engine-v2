import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import { Prisma, type Property } from '../../../generated/prisma/client';
import type { ExtractRepository } from '../extract.repository';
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
const MONTHS_PER_YEAR = 12;

const SYSTEM_PROMPT = `You read rent schedules, rent rolls and leases for a mortgage case.
Return one entry per rented unit:
- property_number: the number of the matching property from the list of properties on this case, matched on the civic address. Use null if you cannot tell.
- tenant: the tenant's name as printed. Use null if not printed.
- rent: the rent as printed, as a number without currency symbols or commas. Use null if not printed.
- period: MONTHLY or YEARLY, the period the printed rent covers.
Do not return total or subtotal rows. Only when a property has no unit rows, return one entry with its printed total.
If the same unit appears in several files, return it once. Never calculate, invent or guess values.`;

const rentSchema = z.object({
  units: z.array(
    z.object({
      property_number: z.number().int().nullable(),
      tenant: z.string().nullable(),
      rent: z.number().nullable(),
      period: z.enum(['MONTHLY', 'YEARLY']),
    }),
  ),
});

type RentUnit = z.infer<typeof rentSchema>['units'][number];

type PropertyRent = { property: Property; monthlyRent: Prisma.Decimal; tenants: string[] };

// Adds up the units of each property. Units without a rent are left out.
function groupByProperty(units: RentUnit[], properties: Property[]): PropertyRent[] {
  const groups: PropertyRent[] = [];

  for (const unit of units) {
    if (unit.rent === null || unit.rent <= 0) continue;
    const property = matchProperty(unit.property_number, properties);

    let group = groups.find((item) => item.property.propertyId === property.propertyId);
    if (!group) {
      group = { property, monthlyRent: new Prisma.Decimal(0), tenants: [] };
      groups.push(group);
    }

    let monthly = new Prisma.Decimal(unit.rent);
    if (unit.period === 'YEARLY') {
      monthly = monthly.dividedBy(MONTHS_PER_YEAR).toDecimalPlaces(2);
    }
    group.monthlyRent = group.monthlyRent.plus(monthly);

    const tenant = (unit.tenant ?? '').trim();
    if (tenant.length > 0 && !group.tenants.includes(tenant)) group.tenants.push(tenant);
  }

  return groups;
}

export class RentScheduleExtractor implements Extractor<Property[]> {
  fieldName = 'rent-schedule';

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
      filename: 'rent-schedule.pdf',
      mimeType: 'application/pdf',
    };
    const result = await ai.parseFile(MODEL, SYSTEM_PROMPT, prompt, file, rentSchema);
    // Save the cost first: the call is paid even if the result is rejected below.
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    const groups = groupByProperty(result.data.units, properties);
    if (groups.length === 0) {
      throw new AppError(422, 'no_rent_found', 'No rent was found in the documents.');
    }

    for (const group of groups) {
      // Without tenant names the old ones stay.
      let tenant: string | undefined;
      if (group.tenants.length > 0) tenant = group.tenants.join(', ');
      await this.propertyRepository.update(group.property.propertyId, {
        monthlyRent: group.monthlyRent.toNumber(),
        tenant,
      });
    }
    return this.propertyRepository.listByCase(caseId);
  }
}
