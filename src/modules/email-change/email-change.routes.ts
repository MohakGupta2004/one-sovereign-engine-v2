import { Router } from 'express';

import type { EmailChangeController } from './email-change.controller';

// The broker check is added in app.ts when this router is mounted.
export function emailChangeRoutes(controller: EmailChangeController) {
  const router = Router();

  router.get('/', controller.listEmailChanges);
  router.post('/:emailChangeId/accept', controller.acceptEmailChange);
  router.post('/:emailChangeId/reject', controller.rejectEmailChange);

  return router;
}
