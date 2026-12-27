import { AppError } from '../../errors/app-error';

export function storageUnavailable() {
  return new AppError(503, 'storage_unavailable', 'Document storage is not configured.');
}

export function fileNotLoaded(filename: string, cause: unknown) {
  const message = `"${filename}" could not be loaded from storage.`;
  return new AppError(503, 'file_not_loaded', message, cause);
}

export function documentNotFound() {
  return new AppError(404, 'document_not_found', 'Document not found.');
}

export function fileTooLarge() {
  return new AppError(413, 'file_too_large', 'A file can be at most 20 MB.');
}

export function tooManyDocuments() {
  return new AppError(409, 'too_many_documents', 'This category already has 20 documents.');
}

export function uploadMissing() {
  return new AppError(409, 'upload_missing', 'The file has not been uploaded yet.');
}

export function notApproved() {
  return new AppError(403, 'not_approved', 'Your broker has not approved this request.');
}

export function consentRequired() {
  return new AppError(403, 'consent_required', 'Upload the signed consent form first.');
}

export function typeNotRequested() {
  return new AppError(403, 'type_not_requested', 'Your broker did not ask for this document.');
}

export function unknownCustomRequest() {
  return new AppError(400, 'unknown_custom_request', 'This case has no such upload field.');
}

export function consentLocked() {
  return new AppError(400, 'consent_locked', 'The consent form can only come from the borrower.');
}

export function pipelineRunning() {
  return new AppError(409, 'pipeline_running', 'The documents are being read. Try again shortly.');
}

export function nothingToRun() {
  return new AppError(409, 'nothing_to_run', 'There are no documents to read.');
}

export function typeNotExtractable() {
  return new AppError(400, 'type_not_extractable', 'This category is not read for this case.');
}
