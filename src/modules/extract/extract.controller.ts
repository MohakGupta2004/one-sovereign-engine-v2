import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import {
  createCaseSchema,
  parseId,
  updateApplicationSchema,
  updateCaseSchema,
} from './extract.schemas';
import type { ExtractService } from './extract.service';
import type { UploadedDoc } from './extractors';

const UPLOAD_FIELDS = ['applications', 'applications[]'];

function collectFiles(grouped: { [field: string]: Express.Multer.File[] } | undefined) {
  const files: Express.Multer.File[] = [];
  if (!grouped) return files;

  for (const fieldName of UPLOAD_FIELDS) {
    const group = grouped[fieldName];
    if (!group) continue;
    for (const file of group) files.push(file);
  }
  return files;
}

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class ExtractController {
  private extractService: ExtractService;

  constructor(extractService: ExtractService) {
    this.extractService = extractService;
  }

  createCase = async (req: Request, res: Response) => {
    const body = parseBody(createCaseSchema, req.body);
    const row = await this.extractService.createCase(body.caseName, body.noOfApplicant);
    res.status(201).json({ caseId: row.caseId });
  };

  listCases = async (req: Request, res: Response) => {
    const rows = await this.extractService.listCases();
    res.json(rows);
  };

  getCase = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const row = await this.extractService.getCase(caseId);
    res.json(row);
  };

  updateCase = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const body = parseBody(updateCaseSchema, req.body);
    const row = await this.extractService.updateCase(caseId, body);
    res.json(row);
  };

  deleteCase = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    await this.extractService.deleteCase(caseId);
    res.status(204).end();
  };

  uploadApplications = async (req: Request, res: Response) => {
    const caseId = parseId(req.query.case_id, 'case_id');
    const grouped = req.files as { [field: string]: Express.Multer.File[] } | undefined;
    const files = collectFiles(grouped);

    const docs: UploadedDoc[] = [];
    for (const file of files) {
      docs.push({ filename: file.originalname, mimeType: file.mimetype, bytes: file.buffer });
    }

    const rows = await this.extractService.uploadApplications(caseId, docs);
    res.status(201).json(rows);
  };

  listApplications = async (req: Request, res: Response) => {
    const caseId = parseId(req.query.case_id, 'case_id');
    const rows = await this.extractService.listApplications(caseId);
    res.json(rows);
  };

  getApplication = async (req: Request, res: Response) => {
    const applicationId = parseId(req.params.applicationId, 'applicationId');
    const row = await this.extractService.getApplication(applicationId);
    res.json(row);
  };

  updateApplication = async (req: Request, res: Response) => {
    const applicationId = parseId(req.params.applicationId, 'applicationId');
    const body = parseBody(updateApplicationSchema, req.body);
    const row = await this.extractService.updateApplication(applicationId, body);
    res.json(row);
  };

  deleteApplication = async (req: Request, res: Response) => {
    const applicationId = parseId(req.params.applicationId, 'applicationId');
    await this.extractService.deleteApplication(applicationId);
    res.status(204).end();
  };
}
