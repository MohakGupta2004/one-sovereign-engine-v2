import { Router } from 'express';

import type { ConsentController } from './consent.controller';

// Broker routes; the broker check is added in app.ts. Borrower routes are in the borrower router.
export function consentRoutes(controller: ConsentController) {
  const router = Router();

  router.get('/:caseId/consent', controller.listForBroker);

  return router;
}
