import type { Prisma, PrismaClient, Property } from '../../generated/prisma/client';
import type { Mortgage, UpdatePropertyData } from './extract.schemas';

export const VALUATION_TBC = 'TBC';

export type NewProperty = {
  proposedAddress: string;
  legalAddress: string | null;
  purchasePrice: Prisma.Decimal | null;
  depositGiven: Prisma.Decimal | null;
  valuation: string;
  // The rest is left empty unless a document or the broker provides it.
  asCompletedValue?: Prisma.Decimal | null;
  asCompletedIncludesGst?: boolean | null;
  landValue?: Prisma.Decimal | null;
  monthlyRent?: Prisma.Decimal | null;
  appraiser?: string | null;
  tenant?: string | null;
  description?: string | null;
  lotSize?: Prisma.Decimal | null;
  livingSpace?: Prisma.Decimal | null;
  yearBuilt?: number | null;
  bedrooms?: number | null;
  bathrooms?: Prisma.Decimal | null;
  existingMortgages?: Mortgage[];
};

// Same as the PATCH body, but valuation is the stored text (never null).
export type PropertyUpdate = Omit<UpdatePropertyData, 'valuation'> & { valuation?: string };

// Services depend on this type, so tests can pass an in-memory fake.
export type PropertyRepository = {
  listByCase(caseId: string): Promise<Property[]>;
  find(propertyId: string): Promise<Property | null>;
  create(caseId: string, data: NewProperty): Promise<Property>;
  update(propertyId: string, data: PropertyUpdate): Promise<Property>;
  delete(propertyId: string): Promise<void>;
  // One transaction: delete the case's properties, create the new ones. Returns listByCase.
  replaceForCase(caseId: string, rows: NewProperty[]): Promise<Property[]>;
};

export class PrismaPropertyRepository implements PropertyRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  listByCase(caseId: string) {
    return this.prisma.property.findMany({
      where: { caseId },
      orderBy: { propertyId: 'asc' },
    });
  }

  find(propertyId: string) {
    return this.prisma.property.findUnique({ where: { propertyId } });
  }

  create(caseId: string, data: NewProperty) {
    return this.prisma.property.create({ data: { ...data, caseId } });
  }

  update(propertyId: string, data: PropertyUpdate) {
    return this.prisma.property.update({ where: { propertyId }, data });
  }

  async delete(propertyId: string) {
    await this.prisma.property.delete({ where: { propertyId } });
  }

  async replaceForCase(caseId: string, rows: NewProperty[]) {
    await this.prisma.$transaction([
      this.prisma.property.deleteMany({ where: { caseId } }),
      this.prisma.property.createMany({
        data: rows.map((row) => ({ ...row, caseId })),
      }),
    ]);
    return this.listByCase(caseId);
  }
}
