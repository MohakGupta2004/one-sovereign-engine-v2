import { Router } from 'express';

import type { DocumentController } from './document.controller';
import type { NotificationController } from './notification.controller';

// Broker routes; the broker check is added in app.ts. Borrower routes are in the borrower router.
export function documentRoutes(controller: DocumentController) {
  const router = Router();

  router.get('/:caseId/documents', controller.listForBroker);
  router.post('/:caseId/documents', controller.createForBroker);
  router.put('/:caseId/document-requests', controller.saveRequests);
  router.post('/:caseId/documents/:documentId/complete', controller.completeForBroker);
  router.get('/:caseId/documents/:documentId/preview', controller.preview);
  router.patch('/:caseId/documents/:documentId', controller.move);
  router.delete('/:caseId/documents/:documentId', controller.remove);
  router.post('/:caseId/pipeline', controller.runPipeline);

  return router;
}

export function notificationRoutes(controller: NotificationController) {
  const router = Router();

  router.get('/', controller.list);
  router.post('/read', controller.markAllRead);

  return router;
}
