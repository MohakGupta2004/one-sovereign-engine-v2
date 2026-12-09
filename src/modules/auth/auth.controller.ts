import type { Request, Response } from 'express';

import { AppError } from '../../errors/app-error';
import { parseBody } from '../../http/parse-body';
import { changePasswordSchema, credentialsSchema, registerSchema } from './auth.schemas';
import type { AuthService } from './auth.service';

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class AuthController {
  private authService: AuthService;

  constructor(authService: AuthService) {
    this.authService = authService;
  }

  register = async (req: Request, res: Response) => {
    const body = parseBody(registerSchema, req.body);
    const result = await this.authService.register(body.email, body.password);
    res.status(201).json(result);
  };

  login = async (req: Request, res: Response) => {
    const body = parseBody(credentialsSchema, req.body);
    const result = await this.authService.login(body.email, body.password);
    res.json(result);
  };

  changePassword = async (req: Request, res: Response) => {
    if (!req.userId) throw new AppError(401, 'unauthorized', 'Login required.');

    const body = parseBody(changePasswordSchema, req.body);
    const result = await this.authService.changePassword(
      req.userId,
      body.password,
      body.newPassword,
    );
    res.json(result);
  };
}
