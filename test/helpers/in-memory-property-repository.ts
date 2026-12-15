import { Prisma, type Property } from '../../src/generated/prisma/client';
import type { UpdatePropertyData } from '../../src/modules/extract/extract.schemas';
import type {
  NewProperty,
  PropertyRepository,
} from '../../src/modules/extract/property.repository';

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
    let appraisedValue: Prisma.Decimal | null = null;
    if (data.appraisedValue !== null) appraisedValue = new Prisma.Decimal(data.appraisedValue);

    const row: Property = {
      propertyId: Bun.randomUUIDv7(),
      proposedAddress: data.proposedAddress,
      legalAddress: data.legalAddress,
      purchasePrice: data.purchasePrice,
      depositGiven: data.depositGiven,
      appraisedValue,
      caseId,
    };
    this.properties.push(row);
    return row;
  }

  async update(propertyId: string, data: UpdatePropertyData) {
    const row = await this.find(propertyId);
    if (!row) throw new Error(`no property ${propertyId}`);

    if (data.proposedAddress !== undefined) row.proposedAddress = data.proposedAddress;
    if (data.legalAddress !== undefined) row.legalAddress = data.legalAddress;
    if (data.purchasePrice !== undefined) {
      if (data.purchasePrice === null) row.purchasePrice = null;
      else row.purchasePrice = new Prisma.Decimal(data.purchasePrice);
    }
    if (data.depositGiven !== undefined) {
      if (data.depositGiven === null) row.depositGiven = null;
      else row.depositGiven = new Prisma.Decimal(data.depositGiven);
    }
    if (data.appraisedValue !== undefined) {
      if (data.appraisedValue === null) row.appraisedValue = null;
      else row.appraisedValue = new Prisma.Decimal(data.appraisedValue);
    }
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
