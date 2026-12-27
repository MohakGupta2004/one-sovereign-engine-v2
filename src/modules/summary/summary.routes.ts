import { Router } from 'express';

import type { SummaryController } from './summary.controller';

export function summaryRoutes(controller: SummaryController) {
  const router = Router();

  router.get('/:caseId', controller.getSummary);
  router.post('/:caseId/deal-story', controller.writeDealStory);

  return router;
}
