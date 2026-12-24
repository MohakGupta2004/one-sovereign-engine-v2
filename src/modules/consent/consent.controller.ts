import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import { parseId } from '../extract/extract.schemas';
import { signConsentSchema } from './consent.schemas';
import type { ConsentService, SigningClient } from './consent.service';

/*
 * The borrower app calls this server from its own, so it passes on the browser's IP address and
 * user agent in X-Client-Ip and X-Client-User-Agent. Without them, the caller's own are recorded.
 */
function signingClient(req: Request): SigningClient {
  const ip = req.get('x-client-ip')?.trim() || req.ip || req.socket.remoteAddress || null;
  const userAgent = req.get('x-client-user-agent')?.trim() || req.get('user-agent') || null;
  return {
    ipAddress: ip ? ip.slice(0, 100) : null,
    userAgent: userAgent ? userAgent.slice(0, 500) : null,
  };
}

// Borrower handlers take the borrower id from the token (res.locals.userId), never from the body.
export class ConsentController {
  private consentService: ConsentService;

  constructor(consentService: ConsentService) {
    this.consentService = consentService;
  }

  getForBorrower = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.consentService.getForBorrower(res.locals.userId, caseId);
    res.json(result);
  };

  sendCode = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.consentService.sendCode(res.locals.userId, caseId);
    res.status(201).json(result);
  };

  sign = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const body = parseBody(signConsentSchema, req.body);
    const result = await this.consentService.sign(
      res.locals.userId,
      caseId,
      body,
      signingClient(req),
    );
    res.status(201).json(result);
  };

  pdfForBorrower = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.consentService.pdfUrlForBorrower(res.locals.userId, caseId);
    res.json(result);
  };

  listForBroker = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.consentService.listForBroker(caseId);
    res.json(result);
  };
}
