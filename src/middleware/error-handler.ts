import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';

import { AppError } from '../errors/app-error';

export function notFound(req: Request, res: Response) {
  res
    .status(404)
    .json({ error: { code: 'not_found', message: `No route for ${req.method} ${req.path}.` } });
}

// Express knows this is the error handler because it takes four arguments, so keep `next`.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(error: unknown, req: Request, res: Response, next: NextFunction) {
  if (error instanceof AppError) {
    // An error that wraps another one, such as a failed AI call, is logged with the original.
    if (error.cause) req.log.error({ err: error }, 'request failed');
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return;
  }

  if (error instanceof multer.MulterError) {
    res.status(400).json({ error: { code: 'upload_error', message: error.message } });
    return;
  }

  // express.json() throws errors with a 4xx `status` and a `type`, e.g. bad JSON (400) or a too-large body (413).
  const clientError = getClientError(error);
  if (clientError) {
    res
      .status(clientError.status)
      .json({ error: { code: clientError.code, message: clientError.message } });
    return;
  }

  // Unknown errors are bugs: log the details, but never send them to the client.
  req.log.error({ err: error }, 'unhandled error');
  res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong.' } });
}

function getClientError(error: unknown) {
  if (!(error instanceof Error)) return null;
  if (!('status' in error) || typeof error.status !== 'number') return null;
  if (error.status < 400 || error.status >= 500) return null;

  let code = 'bad_request';
  if ('type' in error && typeof error.type === 'string') {
    code = error.type.replaceAll('.', '_');
  }
  return { status: error.status, code, message: error.message };
}
