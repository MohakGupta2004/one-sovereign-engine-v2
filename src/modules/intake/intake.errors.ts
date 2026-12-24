import { AppError } from '../../errors/app-error';

export function intakeNotFound() {
  return new AppError(404, 'intake_not_found', 'Intake not found.');
}

// The consent link opens the case, and only approving makes one.
export function noCaseYet(decision: 'PENDING' | 'APPROVED' | 'REJECTED') {
  let message = 'Approve the request first: the link opens the case that approving makes.';
  if (decision === 'REJECTED') message = 'This request was rejected, so it has no case to link to.';
  return new AppError(409, 'no_case', message);
}
