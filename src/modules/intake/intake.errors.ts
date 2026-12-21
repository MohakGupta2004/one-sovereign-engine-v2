import { AppError } from '../../errors/app-error';

export function intakeNotFound() {
  return new AppError(404, 'intake_not_found', 'Intake not found.');
}
