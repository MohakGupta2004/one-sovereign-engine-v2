import { Router } from 'express';

import { requireRole } from '../auth/require-auth';
import type { BorrowerController } from './borrower.controller';

export function borrowerRoutes(controller: BorrowerController, secret: string) {
  const router = Router();
  router.use(requireRole(secret, 'borrower'));

  router.get('/conversations', controller.listConversations);
  router.get('/conversations/:conversationId', controller.getConversation);
  router.put('/conversations/:conversationId', controller.saveConversation);
  router.delete('/conversations/:conversationId', controller.deleteConversation);

  router.post('/cases', controller.createCase);
  router.put('/cases/:caseId/intake', controller.saveIntake);

  return router;
}
