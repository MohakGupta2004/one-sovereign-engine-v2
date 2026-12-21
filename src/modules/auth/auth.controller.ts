import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import {
  borrowerLoginSchema,
  brokerLoginSchema,
  changeBrokerPasswordSchema,
  registerBorrowerSchema,
} from './auth.schemas';
import type { AuthService } from './auth.service';

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class AuthController {
  private authService: AuthService;

  constructor(authService: AuthService) {
    this.authService = authService;
  }

  registerBorrower = async (req: Request, res: Response) => {
    const body = parseBody(registerBorrowerSchema, req.body);
    const result = await this.authService.registerBorrower(body);
    res.status(201).json(result);
  };

  borrowerLogin = async (req: Request, res: Response) => {
    const body = parseBody(borrowerLoginSchema, req.body);
    const result = await this.authService.borrowerLogin(body);
    res.json(result);
  };

  borrowerMe = async (req: Request, res: Response) => {
    const borrowerId = res.locals.userId as string;
    const borrower = await this.authService.getBorrower(borrowerId);
    res.json(borrower);
  };

  brokerLogin = async (req: Request, res: Response) => {
    const body = parseBody(brokerLoginSchema, req.body);
    const result = await this.authService.brokerLogin(body.username, body.password);
    res.json(result);
  };

  brokerMe = async (req: Request, res: Response) => {
    const brokerId = res.locals.userId as string;
    const broker = await this.authService.getBroker(brokerId);
    res.json(broker);
  };

  changeBrokerPassword = async (req: Request, res: Response) => {
    const brokerId = res.locals.userId as string;
    const body = parseBody(changeBrokerPasswordSchema, req.body);
    await this.authService.changeBrokerPassword(brokerId, body.currentPassword, body.newPassword);
    res.status(204).end();
  };
}
