import type { SummaryPicture } from '../../src/generated/prisma/client';
import type { NewPicture, PictureRepository } from '../../src/modules/pictures/picture.repository';

export class InMemoryPictureRepository implements PictureRepository {
  private pictures: SummaryPicture[] = [];

  // Kept in the order they were added. Copies are returned, like a database.
  async list(caseId: string) {
    const rows = this.pictures.filter((row) => row.caseId === caseId);
    return rows.map((row) => ({ ...row }));
  }

  async create(data: NewPicture) {
    this.pictures.push({ ...data, createdAt: new Date() });
  }

  async updateCaption(pictureId: string, caption: string | null) {
    for (const row of this.pictures) {
      if (row.pictureId === pictureId) row.caption = caption;
    }
  }

  async setOrder(caseId: string, pictureIds: string[]) {
    for (const row of this.pictures) {
      if (row.caseId !== caseId) continue;
      const index = pictureIds.indexOf(row.pictureId);
      row.position = index === -1 ? null : index + 1;
    }
  }

  async delete(pictureId: string) {
    this.pictures = this.pictures.filter((row) => row.pictureId !== pictureId);
  }
}
