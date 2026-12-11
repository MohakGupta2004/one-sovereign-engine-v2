import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import type { ApplicationService } from './application.service';
import { parseId, updateApplicationSchema } from './extract.schemas';

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class ApplicationController {
  private applicationService: ApplicationService;

  constructor(applicationService: ApplicationService) {
    this.applicationService = applicationService;
  }

  listApplications = async (req: Request, res: Response) => {
    const caseId = parseId(req.query.case_id, 'case_id');
    const rows = await this.applicationService.listApplications(caseId);
    res.json(rows);
  };

  getApplication = async (req: Request, res: Response) => {
    const applicationId = parseId(req.params.applicationId, 'applicationId');
    const row = await this.applicationService.getApplication(applicationId);
    res.json(row);
  };

  updateApplication = async (req: Request, res: Response) => {
    const applicationId = parseId(req.params.applicationId, 'applicationId');
    const body = parseBody(updateApplicationSchema, req.body);
    const row = await this.applicationService.updateApplication(applicationId, body);
    res.json(row);
  };

  deleteApplication = async (req: Request, res: Response) => {
    const applicationId = parseId(req.params.applicationId, 'applicationId');
    await this.applicationService.deleteApplication(applicationId);
    res.status(204).end();
  };
}
