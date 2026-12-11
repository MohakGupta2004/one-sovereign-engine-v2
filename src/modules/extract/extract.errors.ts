import { AppError } from '../../errors/app-error';

export function caseNotFound() {
  return new AppError(404, 'case_not_found', 'Case not found.');
}

export function applicationNotFound() {
  return new AppError(404, 'application_not_found', 'Application not found.');
}
