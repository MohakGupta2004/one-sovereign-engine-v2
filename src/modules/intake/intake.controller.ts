import type { Request, Response } from 'express';

import { AppError } from '../../errors/app-error';
import { parseId } from '../extract/extract.schemas';
import type { IntakeService } from './intake.service';

export function parseDecision(value: unknown) {
  if (value === undefined) return undefined;
  if (value === 'PENDING' || value === 'APPROVED' || value === 'REJECTED') return value;
  throw new AppError(400, 'invalid_query', 'decision must be PENDING, APPROVED or REJECTED.');
}

export class IntakeController {
  private intakeService: IntakeService;

  constructor(intakeService: IntakeService) {
    this.intakeService = intakeService;
  }

  listIntakes = async (req: Request, res: Response) => {
    const decision = parseDecision(req.query.decision);
    const rows = await this.intakeService.list(decision);
    res.json(rows);
  };

  getIntake = async (req: Request, res: Response) => {
    const intakeId = parseId(req.params.intakeId, 'intakeId');
    const row = await this.intakeService.get(intakeId);
    res.json(row);
  };

  rejectIntake = async (req: Request, res: Response) => {
    const intakeId = parseId(req.params.intakeId, 'intakeId');
    const row = await this.intakeService.reject(intakeId);
    res.json(row);
  };

  approveIntake = async (req: Request, res: Response) => {
    const intakeId = parseId(req.params.intakeId, 'intakeId');
    const result = await this.intakeService.approve(intakeId);
    res.json(result);
  };

  emailConsentLink = async (req: Request, res: Response) => {
    const intakeId = parseId(req.params.intakeId, 'intakeId');
    const result = await this.intakeService.emailConsentLink(intakeId);
    res.json(result);
  };
}
