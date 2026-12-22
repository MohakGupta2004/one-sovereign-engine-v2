import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Case } from '../../../generated/prisma/client';
import type { ExtractRepository } from '../extract.repository';
import type { BudgetItem } from '../extract.schemas';
import type { UploadedDoc } from './base.extractor';
import type { Extractor } from './extractor';
import {
  buildPagesPrompt,
  readSelectedPages,
  requireCaseDocsAndAi,
  selectAllPages,
} from './universal.extractor';

const MODEL = 'gpt-5.4-mini';

const SYSTEM_PROMPT = `You read construction budgets for a mortgage case.
- items: every cost line of the budget, with its name and cost as a number without currency symbols or commas. Do not include subtotal, total or summary rows.
- total_cost: the total construction cost exactly as the document states it. Use null if no total is stated.
If the same budget appears in several files, return it once. Never add, calculate, invent or guess numbers.`;

const budgetSchema = z.object({
  items: z.array(z.object({ item: z.string(), cost: z.number().nullable() })),
  total_cost: z.number().nullable(),
});

function buildItems(lines: z.infer<typeof budgetSchema>['items']): BudgetItem[] {
  const items: BudgetItem[] = [];
  for (const line of lines) {
    const item = line.item.trim();
    if (item.length === 0 || line.cost === null || line.cost < 0) continue;
    items.push({ item, cost: line.cost });
  }
  return items;
}

export class ConstructionBudgetExtractor implements Extractor<Case> {
  fieldName = 'construction-budget';

  private ai: AiClient | null;
  private extractRepository: ExtractRepository;

  constructor(ai: AiClient | null, extractRepository: ExtractRepository) {
    this.ai = ai;
    this.extractRepository = extractRepository;
  }

  async extract(caseId: string, docs: UploadedDoc[]): Promise<Case> {
    const { ai } = await requireCaseDocsAndAi(this.extractRepository, caseId, docs, this.ai);

    const read = await readSelectedPages(docs, selectAllPages);
    const prompt = buildPagesPrompt(read.pageLabels, read.texts);
    const file = {
      bytes: read.pdfBytes,
      filename: 'construction-budget.pdf',
      mimeType: 'application/pdf',
    };
    const result = await ai.parseFile(MODEL, SYSTEM_PROMPT, prompt, file, budgetSchema);
    // Save the cost first: the call is paid even if the result is rejected below.
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    const items = buildItems(result.data.items);
    let total = result.data.total_cost;
    if (total !== null && total <= 0) total = null;
    if (items.length === 0 && total === null) {
      throw new AppError(
        422,
        'no_construction_costs_found',
        'No construction costs were found in the documents.',
      );
    }

    // Both are written, so an older total or older lines never sit beside the new ones.
    return this.extractRepository.updateCase(caseId, {
      constructionCost: total,
      constructionBudget: items,
    });
  }
}
