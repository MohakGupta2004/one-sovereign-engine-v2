import { emailNotSent } from './mail.errors';

const RESEND_URL = 'https://api.resend.com/emails';
const TIMEOUT_MS = 15_000;

export type EmailAttachment = { filename: string; content: Uint8Array };

export type OutgoingEmail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
};

// Services depend on this type, so tests can pass a fake that keeps what it was given.
export type Mailer = {
  send(email: OutgoingEmail): Promise<{ id: string }>;
};

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// Resend's error body is { statusCode, name, message }.
function resendReason(body: unknown, status: number) {
  if (body && typeof body === 'object' && 'message' in body && typeof body.message === 'string') {
    return body.message;
  }
  return `Resend answered ${status}.`;
}

// Sends through Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email).
export class ResendMailer implements Mailer {
  private apiKey: string;
  private from: string;
  private fetch: Fetch;

  constructor(apiKey: string, from: string, fetchImpl: Fetch = fetch) {
    this.apiKey = apiKey;
    this.from = from;
    this.fetch = fetchImpl;
  }

  async send(email: OutgoingEmail) {
    let response: Response;
    try {
      response = await this.fetch(RESEND_URL, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + this.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: this.from,
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
          // Resend takes each file as base64.
          ...(email.attachments?.length
            ? {
                attachments: email.attachments.map((file) => ({
                  filename: file.filename,
                  content: Buffer.from(file.content).toString('base64'),
                })),
              }
            : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw emailNotSent('the server could not reach Resend.', error);
    }

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // Not JSON: the status is all there is to go on.
    }

    if (!response.ok) {
      const reason = resendReason(body, response.status);
      throw emailNotSent(reason, new Error(`Resend ${response.status}: ${reason}`));
    }
    if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') {
      throw emailNotSent('Resend did not say the email was accepted.');
    }
    return { id: body.id };
  }
}
