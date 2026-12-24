import { AppError } from '../errors/app-error';

const MAX_DETAIL_LENGTH = 300;

export function emailUnavailable() {
  const message = 'Email is not set up on the server: add RESEND_API_KEY and EMAIL_FROM.';
  return new AppError(503, 'email_unavailable', message);
}

// `detail` is Resend's own reason, such as an unverified sending domain.
export function emailNotSent(detail: string, cause?: unknown) {
  const message = `The email was not sent: ${detail.slice(0, MAX_DETAIL_LENGTH)}`;
  return new AppError(502, 'email_not_sent', message, cause);
}
