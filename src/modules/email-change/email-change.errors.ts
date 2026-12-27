import { AppError } from '../../errors/app-error';

export function emailChangeNotFound() {
  return new AppError(404, 'email_change_not_found', 'Email change request not found.');
}

export function emailChangeLocked() {
  return new AppError(409, 'email_change_locked', 'This email change was already decided.');
}

export function emailUnchanged() {
  return new AppError(409, 'email_unchanged', 'Emails already go to this address.');
}
