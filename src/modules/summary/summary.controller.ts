import type { Request, Response } from 'express';

import type { PipelineService } from '../documents/pipeline.service';
import { parseId } from '../extract/extract.schemas';
import type { SummaryService } from './summary.service';

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class SummaryController {
  private summaryService: SummaryService;

  private pipelineService: PipelineService;

  constructor(summaryService: SummaryService, pipelineService: PipelineService) {
    this.summaryService = summaryService;
    this.pipelineService = pipelineService;
  }

  getSummary = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.summaryService.getSummary(caseId);
    res.json(result);
  };

  // Goes through the pipeline service for its one-run-per-case lock.
  writeDealStory = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.pipelineService.writeStory(caseId);
    res.json(result);
  };
}
