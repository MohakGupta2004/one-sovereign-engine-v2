import { type NextFunction, type Request, type Response, Router } from 'express';
import multer from 'multer';

import { fileTooLarge } from '../documents/documents.errors';
import type { PictureController } from './picture.controller';

const MAX_FILES = 10;
const MAX_FILE_SIZE = 20 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: MAX_FILES, fileSize: MAX_FILE_SIZE },
}).array('pictures');

// A too big file gets the same error as elsewhere in the API.
function readPictures(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      next(fileTooLarge());
      return;
    }
    next(error);
  });
}

// Broker routes; the broker check is added in app.ts.
export function pictureRoutes(controller: PictureController) {
  const router = Router();

  router.get('/:caseId/pictures', controller.list);
  router.post('/:caseId/pictures', readPictures, controller.upload);
  router.put('/:caseId/pictures/order', controller.reorder);
  router.post('/:caseId/pictures/extract', controller.extract);
  router.patch('/:caseId/pictures/:pictureId', controller.setCaption);
  router.delete('/:caseId/pictures/:pictureId', controller.remove);

  return router;
}
