import { Router } from 'express';

import type { AuthController } from './auth.controller';
import { requireRole } from './require-auth';

export function authRoutes(controller: AuthController, secret: string) {
  const router = Router();

  router.post('/borrower/register', controller.registerBorrower);
  router.post('/borrower/login', controller.borrowerLogin);
  router.get('/borrower/me', requireRole(secret, 'borrower'), controller.borrowerMe);

  router.post('/broker/login', controller.brokerLogin);
  router.get('/broker/me', requireRole(secret, 'broker'), controller.brokerMe);
  router.post('/broker/password', requireRole(secret, 'broker'), controller.changeBrokerPassword);

  return router;
}
