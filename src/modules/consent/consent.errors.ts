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

export function codeRequired() {
  return new AppError(400, 'code_required', 'Email yourself a code first, then enter it to sign.');
}

export function codeExpired() {
  return new AppError(400, 'code_expired', 'This code has expired. Send yourself a new one.');
}

export function codeWrong(triesLeft: number) {
  const tries = triesLeft === 1 ? '1 try' : `${triesLeft} tries`;
  return new AppError(400, 'code_wrong', `That code is not right. ${tries} left.`);
}

export function codeLocked() {
  return new AppError(429, 'code_locked', 'Too many wrong codes. Send yourself a new one.');
}

export function codeTooSoon(seconds: number) {
  return new AppError(
    429,
    'code_too_soon',
    `A code was just sent. Wait ${seconds} seconds before sending another.`,
  );
}

export function tooManyCodes() {
  return new AppError(
    429,
    'too_many_codes',
    'Too many codes were sent in the last hour. Try again later.',
  );
}
