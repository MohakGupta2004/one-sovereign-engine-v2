import type { Request, Response } from 'express';

import { parseId } from './extract.schemas';
import type { Extractor, UploadedDoc } from './extractors';

function collectFiles(
  grouped: { [field: string]: Express.Multer.File[] } | undefined,
  fieldName: string,
) {
  const files: Express.Multer.File[] = [];
  if (!grouped) return files;

  const fields = [fieldName, fieldName + '[]'];
  for (const name of fields) {
    const group = grouped[name];
    if (!group) continue;
    for (const file of group) files.push(file);
  }
  return files;
}

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class ExtractController<T> {
  private extractor: Extractor<T>;

  constructor(extractor: Extractor<T>) {
    this.extractor = extractor;
  }

  get fieldName() {
    return this.extractor.fieldName;
  }

  upload = async (req: Request, res: Response) => {
    const caseId = parseId(req.query.case_id, 'case_id');
    const grouped = req.files as { [field: string]: Express.Multer.File[] } | undefined;
    const files = collectFiles(grouped, this.extractor.fieldName);

    const docs: UploadedDoc[] = [];
    for (const file of files) {
      docs.push({ filename: file.originalname, mimeType: file.mimetype, bytes: file.buffer });
    }

    const result = await this.extractor.extract(caseId, docs);
    res.status(201).json(result);
  };
}
