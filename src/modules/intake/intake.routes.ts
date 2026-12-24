import { Router } from 'express';

import type { IntakeController } from './intake.controller';

// The broker check is added in app.ts when this router is mounted.
export function intakeRoutes(controller: IntakeController) {
  const router = Router();

  router.get('/', controller.listIntakes);
  router.get('/:intakeId', controller.getIntake);
  router.post('/:intakeId/reject', controller.rejectIntake);
  router.post('/:intakeId/approve', controller.approveIntake);
  router.post('/:intakeId/email', controller.emailConsentLink);

  return router;
}
