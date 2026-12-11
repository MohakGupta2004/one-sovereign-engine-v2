import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import {
  createFinancialRecordSchema,
  parseId,
  updateFinancialRecordSchema,
} from './extract.schemas';
import type { FinancialRecordService } from './financial-record.service';

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class FinancialRecordController {
  private financialRecordService: FinancialRecordService;

  constructor(financialRecordService: FinancialRecordService) {
    this.financialRecordService = financialRecordService;
  }

  listFinancialRecords = async (req: Request, res: Response) => {
    const caseId = parseId(req.query.case_id, 'case_id');
    const rows = await this.financialRecordService.listFinancialRecords(caseId);
    res.json(rows);
  };

  getFinancialRecord = async (req: Request, res: Response) => {
    const financialRecordId = parseId(req.params.financialRecordId, 'financialRecordId');
    const row = await this.financialRecordService.getFinancialRecord(financialRecordId);
    res.json(row);
  };

  createFinancialRecord = async (req: Request, res: Response) => {
    const body = parseBody(createFinancialRecordSchema, req.body);
    const row = await this.financialRecordService.createFinancialRecord(body);
    res.status(201).json(row);
  };

  updateFinancialRecord = async (req: Request, res: Response) => {
    const financialRecordId = parseId(req.params.financialRecordId, 'financialRecordId');
    const body = parseBody(updateFinancialRecordSchema, req.body);
    const row = await this.financialRecordService.updateFinancialRecord(financialRecordId, body);
    res.json(row);
  };

  deleteFinancialRecord = async (req: Request, res: Response) => {
    const financialRecordId = parseId(req.params.financialRecordId, 'financialRecordId');
    await this.financialRecordService.deleteFinancialRecord(financialRecordId);
    res.status(204).end();
  };
}
