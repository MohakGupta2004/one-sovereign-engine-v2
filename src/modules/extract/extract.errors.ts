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

export function noProperties() {
  return new AppError(409, 'no_properties', 'Extract the appraisal for this case first.');
}

export function assignmentNeedsBothSides(role: 'ASSIGNOR' | 'ASSIGNEE') {
  const all = role === 'ASSIGNOR' ? 'an assignor' : 'an assignee';
  const missing = role === 'ASSIGNOR' ? 'an assignee' : 'an assignor';
  return new AppError(
    409,
    'assignment_needs_both_sides',
    `This would make every applicant ${all}, but an assignment needs ${missing} too. To swap roles, set one applicant to No role first.`,
  );
}
