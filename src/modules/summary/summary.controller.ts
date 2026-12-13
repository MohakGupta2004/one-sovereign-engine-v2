import type { Request, Response } from 'express';

import { parseId } from '../extract/extract.schemas';
import type { SummaryService } from './summary.service';

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class SummaryController {
  private summaryService: SummaryService;

  constructor(summaryService: SummaryService) {
    this.summaryService = summaryService;
  }

  getSummary = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.summaryService.getSummary(caseId);
    res.json(result);
  };
}
