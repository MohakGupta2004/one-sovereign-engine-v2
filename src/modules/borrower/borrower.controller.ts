import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import { parseId } from '../extract/extract.schemas';
import {
  createIntakeSchema,
  parseConversationId,
  saveConversationSchema,
  saveIntakeSchema,
} from './borrower.schemas';
import type { BorrowerService } from './borrower.service';

// The borrower id always comes from the token (res.locals.userId), never from the body.
export class BorrowerController {
  private borrowerService: BorrowerService;

  constructor(borrowerService: BorrowerService) {
    this.borrowerService = borrowerService;
  }

  listConversations = async (req: Request, res: Response) => {
    const rows = await this.borrowerService.listConversations(res.locals.userId);
    res.json(rows);
  };

  getConversation = async (req: Request, res: Response) => {
    const conversationId = parseConversationId(req.params.conversationId);
    const row = await this.borrowerService.getConversation(res.locals.userId, conversationId);
    res.json(row);
  };

  saveConversation = async (req: Request, res: Response) => {
    const conversationId = parseConversationId(req.params.conversationId);
    const body = parseBody(saveConversationSchema, req.body);
    const row = await this.borrowerService.saveConversation(
      res.locals.userId,
      conversationId,
      body,
    );
    res.json(row);
  };

  deleteConversation = async (req: Request, res: Response) => {
    const conversationId = parseConversationId(req.params.conversationId);
    await this.borrowerService.deleteConversation(res.locals.userId, conversationId);
    res.status(204).end();
  };

  createIntake = async (req: Request, res: Response) => {
    const body = parseBody(createIntakeSchema, req.body);
    const result = await this.borrowerService.createIntake(res.locals.userId, body);
    if (result.created) {
      res.status(201).json(result);
    } else {
      res.status(200).json(result);
    }
  };

  saveIntake = async (req: Request, res: Response) => {
    const intakeId = parseId(req.params.intakeId, 'intakeId');
    const body = parseBody(saveIntakeSchema, req.body);
    const intake = await this.borrowerService.saveIntake(res.locals.userId, intakeId, body);
    res.json(intake);
  };
}
