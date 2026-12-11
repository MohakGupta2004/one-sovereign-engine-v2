import { Router } from 'express';
import multer from 'multer';

import type { ExtractController } from './extract.controller';

const MAX_FILES = 20;
const MAX_FILE_SIZE = 20 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: MAX_FILES, fileSize: MAX_FILE_SIZE },
});

export function extractRoutes(controller: ExtractController) {
  const router = Router();

  router.post('/cases', controller.createCase);
  router.get('/cases', controller.listCases);
  router.get('/cases/:caseId', controller.getCase);
  router.patch('/cases/:caseId', controller.updateCase);
  router.delete('/cases/:caseId', controller.deleteCase);

  router.post(
    '/applications',
    upload.fields([{ name: 'applications' }, { name: 'applications[]' }]),
    controller.uploadApplications,
  );
  router.get('/applications', controller.listApplications);
  router.get('/applications/:applicationId', controller.getApplication);
  router.patch('/applications/:applicationId', controller.updateApplication);
  router.delete('/applications/:applicationId', controller.deleteApplication);

  return router;
}
