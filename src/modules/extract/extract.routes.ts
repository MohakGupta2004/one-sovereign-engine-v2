import { Router } from 'express';
import multer from 'multer';

import type { ApplicationController } from './application.controller';
import type { CaseController } from './case.controller';
import type { ExtractController } from './extract.controller';

const MAX_FILES = 20;
const MAX_FILE_SIZE = 20 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: MAX_FILES, fileSize: MAX_FILE_SIZE },
});

export function extractRoutes(
  caseController: CaseController,
  applicationController: ApplicationController,
  extractControllers: ExtractController<unknown>[],
) {
  const router = Router();

  router.post('/cases', caseController.createCase);
  router.get('/cases', caseController.listCases);
  router.get('/cases/:caseId', caseController.getCase);
  router.patch('/cases/:caseId', caseController.updateCase);
  router.delete('/cases/:caseId', caseController.deleteCase);

  for (const controller of extractControllers) {
    const fields = [{ name: controller.fieldName }, { name: controller.fieldName + '[]' }];
    router.post('/' + controller.fieldName, upload.fields(fields), controller.upload);
  }

  router.get('/applications', applicationController.listApplications);
  router.get('/applications/:applicationId', applicationController.getApplication);
  router.patch('/applications/:applicationId', applicationController.updateApplication);
  router.delete('/applications/:applicationId', applicationController.deleteApplication);

  return router;
}
