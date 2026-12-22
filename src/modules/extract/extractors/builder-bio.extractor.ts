import { z } from 'zod';

import { calculateCost } from '../../../ai/ai-cost';
import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Case } from '../../../generated/prisma/client';
import type { ExtractRepository } from '../extract.repository';
import type { BuilderProject } from '../extract.schemas';
import type { UploadedDoc } from './base.extractor';
import type { Extractor } from './extractor';
import {
  buildPagesPrompt,
  readSelectedPages,
  requireCaseDocsAndAi,
  selectAllPages,
} from './universal.extractor';

const MODEL = 'gpt-5.4-mini';

const SYSTEM_PROMPT = `You read a builder's biography or project history for a construction mortgage case.
Return one entry per project the builder has done or is doing:
- completed: when it was completed, as printed (for example "2022"). Use null if not printed.
- type: the kind of project, for example "Duplex". Use null if not printed.
- address: the project's address or location. Use null if not printed.
- value: the project's value as a number without currency symbols or commas. Use null if not printed.
If the same project appears in several files, return it once. Never invent or guess values.`;

const bioSchema = z.object({
  projects: z.array(
    z.object({
      completed: z.string().nullable(),
      type: z.string().nullable(),
      address: z.string().nullable(),
      value: z.number().nullable(),
    }),
  ),
});

function buildProjects(entries: z.infer<typeof bioSchema>['projects']): BuilderProject[] {
  const projects: BuilderProject[] = [];
  for (const entry of entries) {
    let value = entry.value;
    if (value !== null && value < 0) value = null;

    const isEmpty = !entry.completed && !entry.type && !entry.address && value === null;
    if (isEmpty) continue;
    projects.push({
      completed: entry.completed,
      type: entry.type,
      address: entry.address,
      value,
    });
  }
  return projects;
}

export class BuilderBioExtractor implements Extractor<Case> {
  fieldName = 'builder-bio';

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
    const file = { bytes: read.pdfBytes, filename: 'builder-bio.pdf', mimeType: 'application/pdf' };
    const result = await ai.parseFile(MODEL, SYSTEM_PROMPT, prompt, file, bioSchema);
    // Save the cost first: the call is paid even if the result is rejected below.
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    const projects = buildProjects(result.data.projects);
    if (projects.length === 0) {
      throw new AppError(422, 'no_projects_found', 'No projects were found in the documents.');
    }
    return this.extractRepository.updateCase(caseId, { builderProjects: projects });
  }
}
