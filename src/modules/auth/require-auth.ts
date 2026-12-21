import type { NextFunction, Request, Response } from 'express';

import { AppError } from '../../errors/app-error';
import { type AuthRole, verifyToken } from './token';

// Returns Express middleware that checks the Bearer token and its role.
export function requireRole(secret: string, role: AuthRole) {
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw new AppError(401, 'unauthorized', 'Sign in to continue.');
    }

    const token = header.slice(7);
    const payload = verifyToken(secret, token);
    if (!payload) {
      throw new AppError(401, 'unauthorized', 'Sign in to continue.');
    }

    if (payload.role !== role) {
      throw new AppError(403, 'forbidden', 'You cannot do this.');
    }

    res.locals.userId = payload.sub;
    next();
  };
}
