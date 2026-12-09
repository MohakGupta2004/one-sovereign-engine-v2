import { Router } from 'express';

import type { AuthMiddleware } from '../../middleware/auth.middleware';
import type { AuthController } from './auth.controller';

export function authRoutes(controller: AuthController, auth: AuthMiddleware) {
  const router = Router();
  router.post('/register', controller.register);
  router.post('/login', controller.login);
  router.patch('/password', auth.requireAuth, controller.changePassword);
  return router;
}
