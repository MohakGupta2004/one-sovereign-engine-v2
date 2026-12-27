import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import { parseId } from '../extract/extract.schemas';
import { parseDecision } from '../intake/intake.controller';
import { createEmailChangeSchema } from './email-change.schemas';
import type { EmailChangeService } from './email-change.service';

export class EmailChangeController {
  private emailChangeService: EmailChangeService;

  constructor(emailChangeService: EmailChangeService) {
    this.emailChangeService = emailChangeService;
  }

  // Borrower route: the borrower id comes from the token (res.locals.userId), never from the body.
  createEmailChange = async (req: Request, res: Response) => {
    const body = parseBody(createEmailChangeSchema, req.body);
    const result = await this.emailChangeService.create(res.locals.userId, body.newEmail);
    if (result.created) {
      res.status(201).json(result);
    } else {
      res.status(200).json(result);
    }
  };

  listEmailChanges = async (req: Request, res: Response) => {
    const decision = parseDecision(req.query.decision);
    const rows = await this.emailChangeService.list(decision);
    res.json(rows);
  };

  acceptEmailChange = async (req: Request, res: Response) => {
    const emailChangeId = parseId(req.params.emailChangeId, 'emailChangeId');
    const result = await this.emailChangeService.accept(emailChangeId);
    res.json(result);
  };

  rejectEmailChange = async (req: Request, res: Response) => {
    const emailChangeId = parseId(req.params.emailChangeId, 'emailChangeId');
    const row = await this.emailChangeService.reject(emailChangeId);
    res.json(row);
  };
}
