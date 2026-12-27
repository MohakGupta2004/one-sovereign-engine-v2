import { Router } from 'express';

import { requireRole } from '../auth/require-auth';
import type { ConsentController } from '../consent/consent.controller';
import type { DocumentController } from '../documents/document.controller';
import type { EmailChangeController } from '../email-change/email-change.controller';
import type { BorrowerController } from './borrower.controller';

export function borrowerRoutes(
  controller: BorrowerController,
  documentController: DocumentController,
  consentController: ConsentController,
  emailChangeController: EmailChangeController,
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

  // Asks the broker to send emails elsewhere. It never makes a case.
  router.post('/email-changes', emailChangeController.createEmailChange);

  router.get('/cases/:caseId/documents', documentController.listForBorrower);
  router.post('/cases/:caseId/documents', documentController.createForBorrower);
  router.post(
    '/cases/:caseId/documents/:documentId/complete',
    documentController.completeForBorrower,
  );

  // The consent is signed on the page; the signed PDF is made by the server.
  router.get('/cases/:caseId/consent', consentController.getForBorrower);
  router.post('/cases/:caseId/consent/code', consentController.sendCode);
  router.post('/cases/:caseId/consent', consentController.sign);
  router.get('/cases/:caseId/consent/pdf', consentController.pdfForBorrower);

  return router;
}
