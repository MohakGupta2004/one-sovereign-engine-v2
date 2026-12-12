import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import type { CaseService } from './case.service';
import { createCaseSchema, parseId, updateCaseSchema } from './extract.schemas';

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class CaseController {
  private caseService: CaseService;

  constructor(caseService: CaseService) {
    this.caseService = caseService;
  }

  createCase = async (req: Request, res: Response) => {
    const body = parseBody(createCaseSchema, req.body);
    const row = await this.caseService.createCase(body.caseName, body.noOfApplicant);
    res.status(201).json({ caseId: row.caseId });
  };

  listCases = async (req: Request, res: Response) => {
    const rows = await this.caseService.listCases();
    res.json(rows);
  };

  getCase = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const row = await this.caseService.getCase(caseId);
    res.json(row);
  };

  getAiCost = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.caseService.getAiCost(caseId);
    res.json(result);
  };

  updateCase = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const body = parseBody(updateCaseSchema, req.body);
    const row = await this.caseService.updateCase(caseId, body);
    res.json(row);
  };

  deleteCase = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    await this.caseService.deleteCase(caseId);
    res.status(204).end();
  };
}
