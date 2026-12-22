import type { Property } from '../../src/generated/prisma/client';
import type {
  NewProperty,
  PropertyRepository,
  PropertyUpdate,
} from '../../src/modules/extract/property.repository';
import { applyUpdate } from './apply-update';

const DECIMAL_KEYS = [
  'purchasePrice',
  'depositGiven',
  'asCompletedValue',
  'landValue',
  'monthlyRent',
  'lotSize',
  'livingSpace',
  'bathrooms',
];

export class InMemoryPropertyRepository implements PropertyRepository {
  private properties: Property[] = [];

  async listByCase(caseId: string) {
    const rows: Property[] = [];
    for (const row of this.properties) {
      if (row.caseId === caseId) rows.push(row);
    }
    return rows;
  }

  async find(propertyId: string) {
    for (const row of this.properties) {
      if (row.propertyId === propertyId) return row;
    }
    return null;
  }

  async create(caseId: string, data: NewProperty) {
    const row: Property = {
      propertyId: Bun.randomUUIDv7(),
      proposedAddress: data.proposedAddress,
      legalAddress: data.legalAddress,
      purchasePrice: data.purchasePrice,
      depositGiven: data.depositGiven,
      valuation: data.valuation,
      asCompletedValue: data.asCompletedValue ?? null,
      asCompletedIncludesGst: data.asCompletedIncludesGst ?? null,
      landValue: data.landValue ?? null,
      monthlyRent: data.monthlyRent ?? null,
      appraiser: data.appraiser ?? null,
      tenant: data.tenant ?? null,
      description: data.description ?? null,
      lotSize: data.lotSize ?? null,
      livingSpace: data.livingSpace ?? null,
      yearBuilt: data.yearBuilt ?? null,
      bedrooms: data.bedrooms ?? null,
      bathrooms: data.bathrooms ?? null,
      existingMortgages: data.existingMortgages ?? [],
      caseId,
    };
    this.properties.push(row);
    return row;
  }

  async update(propertyId: string, data: PropertyUpdate) {
    const row = await this.find(propertyId);
    if (!row) throw new Error(`no property ${propertyId}`);

    applyUpdate(row, data, DECIMAL_KEYS);
    return row;
  }

  async delete(propertyId: string) {
    const remaining: Property[] = [];
    for (const row of this.properties) {
      if (row.propertyId !== propertyId) remaining.push(row);
    }
    this.properties = remaining;
  }

  async replaceForCase(caseId: string, rows: NewProperty[]) {
    const remaining: Property[] = [];
    for (const row of this.properties) {
      if (row.caseId !== caseId) remaining.push(row);
    }
    this.properties = remaining;

    for (const row of rows) {
      await this.create(caseId, row);
    }
    return this.listByCase(caseId);
  }
}
