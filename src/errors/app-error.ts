// Throw this from any layer. The error handler turns it into a JSON response with this status.
export class AppError extends Error {
  status: number;
  code: string;

  // `cause` is the original error. It goes to the server log, never to the client.
  constructor(status: number, code: string, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}
