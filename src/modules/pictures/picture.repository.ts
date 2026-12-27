import type { PictureSource, PrismaClient, SummaryPicture } from '../../generated/prisma/client';

export type NewPicture = {
  pictureId: string;
  caseId: string;
  objectId: string;
  source: PictureSource;
  caption: string | null;
  position: number | null;
  contentHash: string;
};

// Services depend on this type, so tests can pass an in-memory fake.
export type PictureRepository = {
  // Oldest first.
  list(caseId: string): Promise<SummaryPicture[]>;
  create(data: NewPicture): Promise<void>;
  updateCaption(pictureId: string, caption: string | null): Promise<void>;
  // The given pictures get positions 1, 2, ...; the others of the case get none.
  setOrder(caseId: string, pictureIds: string[]): Promise<void>;
  delete(pictureId: string): Promise<void>;
};

export class PrismaPictureRepository implements PictureRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  list(caseId: string) {
    return this.prisma.summaryPicture.findMany({
      where: { caseId },
      orderBy: [{ createdAt: 'asc' }, { pictureId: 'asc' }],
    });
  }

  async create(data: NewPicture) {
    await this.prisma.summaryPicture.create({ data });
  }

  async updateCaption(pictureId: string, caption: string | null) {
    await this.prisma.summaryPicture.update({ where: { pictureId }, data: { caption } });
  }

  async setOrder(caseId: string, pictureIds: string[]) {
    const updates = [
      this.prisma.summaryPicture.updateMany({ where: { caseId }, data: { position: null } }),
    ];
    for (let index = 0; index < pictureIds.length; index++) {
      updates.push(
        this.prisma.summaryPicture.updateMany({
          where: { caseId, pictureId: pictureIds[index] },
          data: { position: index + 1 },
        }),
      );
    }
    await this.prisma.$transaction(updates);
  }

  async delete(pictureId: string) {
    await this.prisma.summaryPicture.deleteMany({ where: { pictureId } });
  }
}
