import { Router } from 'express';

import type { IntakeController } from './intake.controller';

// The broker check is added in app.ts when this router is mounted.
export function intakeRoutes(controller: IntakeController) {
  const router = Router();

  router.get('/', controller.listIntakes);
  router.get('/:caseId', controller.getIntake);
  router.post('/:caseId/reject', controller.rejectIntake);
  router.post('/:caseId/approve', controller.approveIntake);

  return router;
}
