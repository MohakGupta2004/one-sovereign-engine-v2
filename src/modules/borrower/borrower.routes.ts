import { Router } from 'express';

import { requireRole } from '../auth/require-auth';
import type { DocumentController } from '../documents/document.controller';
import type { BorrowerController } from './borrower.controller';

export function borrowerRoutes(
  controller: BorrowerController,
  documentController: DocumentController,
  secret: string,
) {
  const router = Router();
  router.use(requireRole(secret, 'borrower'));

  router.get('/conversations', controller.listConversations);
  router.get('/conversations/:conversationId', controller.getConversation);
  router.put('/conversations/:conversationId', controller.saveConversation);
  router.delete('/conversations/:conversationId', controller.deleteConversation);

  // A chat becomes a request for the broker. Only an approved request becomes a case.
  router.post('/intakes', controller.createIntake);
  router.put('/intakes/:intakeId', controller.saveIntake);

  router.get('/cases/:caseId/documents', documentController.listForBorrower);
  router.post('/cases/:caseId/documents', documentController.createForBorrower);
  router.post(
    '/cases/:caseId/documents/:documentId/complete',
    documentController.completeForBorrower,
  );

  return router;
}
