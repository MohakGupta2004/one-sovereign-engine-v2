import type { NetWorthType, Prisma, PrismaClient } from '../../generated/prisma/client';

export type ApplicantRef = { applicationId: string; name: string };

// Flat shape returned by the API.
export type FinancialRecordView = {
  financialRecordId: string;
  applicationId: string; // primary applicant
  applicantName: string;
  netWorthType: NetWorthType;
  netWorth: Prisma.Decimal | null;
  secondaryApplicants: ApplicantRef[];
};

export type NewFinancialRecord = {
  applicationId: string;
  netWorthType: NetWorthType;
  netWorth: number | null;
  secondaryApplicantIds: string[];
};

export type FinancialRecordUpdate = {
  netWorthType?: NetWorthType;
  netWorth?: number | null;
  secondaryApplicantIds?: string[]; // when given, REPLACE the mapping rows for this primary
};

// Services depend on this type, so tests can pass an in-memory fake.
export type FinancialRecordRepository = {
  listByCase(caseId: string): Promise<FinancialRecordView[]>;
  find(financialRecordId: string): Promise<FinancialRecordView | null>;
  findByApplicant(applicationId: string): Promise<FinancialRecordView | null>;
  findPrimaryOf(secondaryApplicationId: string): Promise<string | null>;
  create(record: NewFinancialRecord): Promise<FinancialRecordView>;
  update(financialRecordId: string, data: FinancialRecordUpdate): Promise<FinancialRecordView>;
  delete(financialRecordId: string): Promise<void>;
  replaceForCase(
    applicationIds: string[],
    records: NewFinancialRecord[],
  ): Promise<FinancialRecordView[]>;
};

// The only place that knows the relation shape the views are built from.
const RECORD_INCLUDE = {
  application: {
    include: {
      secondaryApplicants: {
        include: { secondaryApplicant: true },
      },
    },
  },
} as const;

type RecordRow = {
  financialRecordId: string;
  applicationId: string;
  netWorthType: NetWorthType;
  netWorth: Prisma.Decimal | null;
  application: {
    name: string;
    secondaryApplicants: {
      secondaryApplicant: { applicationId: string; name: string };
    }[];
  };
};

async function createMappings(
  tx: Prisma.TransactionClient,
  primaryApplicantId: string,
  secondaryApplicantIds: string[],
): Promise<void> {
  for (const secondaryApplicantId of secondaryApplicantIds) {
    await tx.applicantMapping.create({
      data: { primaryApplicantId, secondaryApplicantId },
    });
  }
}

async function insertRecord(
  tx: Prisma.TransactionClient,
  record: NewFinancialRecord,
): Promise<RecordRow> {
  const row = await tx.financialRecord.create({
    data: {
      applicationId: record.applicationId,
      netWorthType: record.netWorthType,
      netWorth: record.netWorth,
    },
  });
  await createMappings(tx, record.applicationId, record.secondaryApplicantIds);

  return tx.financialRecord.findUniqueOrThrow({
    where: { financialRecordId: row.financialRecordId },
    include: RECORD_INCLUDE,
  });
}

export class PrismaFinancialRecordRepository implements FinancialRecordRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  private toView(row: RecordRow): FinancialRecordView {
    const secondaryApplicants: ApplicantRef[] = [];
    for (const mapping of row.application.secondaryApplicants) {
      secondaryApplicants.push({
        applicationId: mapping.secondaryApplicant.applicationId,
        name: mapping.secondaryApplicant.name,
      });
    }
    secondaryApplicants.sort((a, b) => a.applicationId.localeCompare(b.applicationId));

    return {
      financialRecordId: row.financialRecordId,
      applicationId: row.applicationId,
      applicantName: row.application.name,
      netWorthType: row.netWorthType,
      netWorth: row.netWorth,
      secondaryApplicants,
    };
  }

  async listByCase(caseId: string) {
    const rows = await this.prisma.financialRecord.findMany({
      where: { application: { caseId } },
      orderBy: { financialRecordId: 'asc' },
      include: RECORD_INCLUDE,
    });

    const views: FinancialRecordView[] = [];
    for (const row of rows) views.push(this.toView(row));
    return views;
  }

  async find(financialRecordId: string) {
    const row = await this.prisma.financialRecord.findUnique({
      where: { financialRecordId },
      include: RECORD_INCLUDE,
    });
    if (!row) return null;
    return this.toView(row);
  }

  async findByApplicant(applicationId: string) {
    const row = await this.prisma.financialRecord.findUnique({
      where: { applicationId },
      include: RECORD_INCLUDE,
    });
    if (!row) return null;
    return this.toView(row);
  }

  async findPrimaryOf(secondaryApplicationId: string) {
    const row = await this.prisma.applicantMapping.findUnique({
      where: { secondaryApplicantId: secondaryApplicationId },
    });
    if (!row) return null;
    return row.primaryApplicantId;
  }

  async create(record: NewFinancialRecord) {
    const row = await this.prisma.$transaction((tx) => insertRecord(tx, record));
    return this.toView(row);
  }

  async update(financialRecordId: string, data: FinancialRecordUpdate) {
    const row = await this.prisma.$transaction(async (tx) => {
      const updateData: { netWorthType?: NetWorthType; netWorth?: number | null } = {};
      if (data.netWorthType !== undefined) updateData.netWorthType = data.netWorthType;
      if (data.netWorth !== undefined) updateData.netWorth = data.netWorth;

      const saved = await tx.financialRecord.update({
        where: { financialRecordId },
        data: updateData,
      });

      if (data.secondaryApplicantIds !== undefined) {
        await tx.applicantMapping.deleteMany({
          where: { primaryApplicantId: saved.applicationId },
        });
        await createMappings(tx, saved.applicationId, data.secondaryApplicantIds);
      }

      return tx.financialRecord.findUniqueOrThrow({
        where: { financialRecordId },
        include: RECORD_INCLUDE,
      });
    });
    return this.toView(row);
  }

  async delete(financialRecordId: string) {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.financialRecord.findUnique({ where: { financialRecordId } });
      if (!row) return;

      await tx.applicantMapping.deleteMany({
        where: { primaryApplicantId: row.applicationId },
      });
      await tx.financialRecord.delete({ where: { financialRecordId } });
    });
  }

  async replaceForCase(applicationIds: string[], records: NewFinancialRecord[]) {
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.applicantMapping.deleteMany({
        where: {
          OR: [
            { primaryApplicantId: { in: applicationIds } },
            { secondaryApplicantId: { in: applicationIds } },
          ],
        },
      });
      await tx.financialRecord.deleteMany({ where: { applicationId: { in: applicationIds } } });

      const created: RecordRow[] = [];
      for (const record of records) created.push(await insertRecord(tx, record));
      return created;
    });

    const views: FinancialRecordView[] = [];
    for (const row of rows) views.push(this.toView(row));
    return views;
  }
}
