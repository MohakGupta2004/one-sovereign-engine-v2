import type { NextFunction, Request, Response } from 'express';

import { AppError } from '../errors/app-error';
import type { TokenService } from '../modules/auth/token.service';

export class AuthMiddleware {
  private tokens: TokenService;

  constructor(tokens: TokenService) {
    this.tokens = tokens;
  }

  // Expects "Authorization: Bearer <token>". Sets req.userId for the next handlers.
  requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw new AppError(401, 'unauthorized', 'Login required.');
    }

    const token = header.slice('Bearer '.length);
    const userId = this.tokens.getUserId(token);
    if (!userId) throw new AppError(401, 'unauthorized', 'Login required.');

    req.userId = userId;
    next();
  };
}
