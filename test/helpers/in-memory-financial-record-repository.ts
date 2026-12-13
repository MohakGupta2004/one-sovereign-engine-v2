import type {
  FinancialRecordRepository,
  FinancialRecordView,
} from '../../src/modules/extract/financial-record.repository';

type StoredView = { caseId: string; view: FinancialRecordView };

export class InMemoryFinancialRecordRepository implements FinancialRecordRepository {
  private views: StoredView[] = [];

  add(caseId: string, view: FinancialRecordView) {
    this.views.push({ caseId, view });
  }

  async listByCase(caseId: string) {
    const rows: FinancialRecordView[] = [];
    for (const stored of this.views) {
      if (stored.caseId === caseId) rows.push(stored.view);
    }
    return rows;
  }

  async find(): Promise<FinancialRecordView | null> {
    throw new Error('Not used in tests.');
  }

  async findByApplicant(): Promise<FinancialRecordView | null> {
    throw new Error('Not used in tests.');
  }

  async findPrimaryOf(): Promise<string | null> {
    throw new Error('Not used in tests.');
  }

  async create(): Promise<FinancialRecordView> {
    throw new Error('Not used in tests.');
  }

  async update(): Promise<FinancialRecordView> {
    throw new Error('Not used in tests.');
  }

  async delete(): Promise<void> {
    throw new Error('Not used in tests.');
  }

  async replaceForCase(): Promise<FinancialRecordView[]> {
    throw new Error('Not used in tests.');
  }
}
