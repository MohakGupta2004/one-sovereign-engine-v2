import { AppError } from '../../errors/app-error';

export function formOutdated() {
  return new AppError(
    409,
    'form_outdated',
    'The consent form has changed since you opened it. Read it again, then sign.',
  );
}

export function statementsNotAccepted() {
  return new AppError(
    400,
    'statements_not_accepted',
    'Tick every statement to agree to it before you sign.',
  );
}

export function nameMismatch(accountName: string) {
  return new AppError(
    400,
    'name_mismatch',
    `Type your full name as it is on your account: ${accountName}.`,
  );
}

export function invalidSignature(message: string) {
  return new AppError(400, 'invalid_signature', message);
}

export function consentAlreadySigned() {
  return new AppError(409, 'consent_already_signed', 'You have already signed the consent.');
}

export function consentNotSigned() {
  return new AppError(404, 'consent_not_signed', 'The consent has not been signed yet.');
}
