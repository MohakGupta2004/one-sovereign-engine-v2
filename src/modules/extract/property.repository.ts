import type { Prisma, PrismaClient, Property } from '../../generated/prisma/client';
import type { UpdatePropertyData } from './extract.schemas';

export const VALUATION_TBC = 'TBC';

export type NewProperty = {
  proposedAddress: string;
  legalAddress: string | null;
  purchasePrice: Prisma.Decimal | null;
  depositGiven: Prisma.Decimal | null;
  valuation: string;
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
    return this.prisma.property.create({
      data: {
        caseId,
        proposedAddress: data.proposedAddress,
        legalAddress: data.legalAddress,
        purchasePrice: data.purchasePrice,
        depositGiven: data.depositGiven,
        valuation: data.valuation,
      },
    });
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
        data: rows.map((row) => ({
          caseId,
          proposedAddress: row.proposedAddress,
          legalAddress: row.legalAddress,
          purchasePrice: row.purchasePrice,
          depositGiven: row.depositGiven,
          valuation: row.valuation,
        })),
      }),
    ]);
    return this.listByCase(caseId);
  }
}
