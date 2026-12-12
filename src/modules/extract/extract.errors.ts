import { AppError } from '../../errors/app-error';

export function caseNotFound() {
  return new AppError(404, 'case_not_found', 'Case not found.');
}

export function applicationNotFound() {
  return new AppError(404, 'application_not_found', 'Application not found.');
}

export function financialRecordNotFound() {
  return new AppError(404, 'financial_record_not_found', 'Financial record not found.');
}

export function propertyNotFound() {
  return new AppError(404, 'property_not_found', 'Property not found.');
}
