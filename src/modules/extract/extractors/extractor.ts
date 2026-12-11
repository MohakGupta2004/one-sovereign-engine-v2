import type { UploadedDoc } from './base.extractor';

// Anything that turns uploaded documents for a case into saved rows.
// `fieldName` is both the URL path (POST /<fieldName>) and the multipart field name.
export interface Extractor<T> {
  fieldName: string;
  extract(caseId: string, docs: UploadedDoc[]): Promise<T>;
}
