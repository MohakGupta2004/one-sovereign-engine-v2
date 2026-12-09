import { z } from 'zod';

import { AppError } from '../errors/app-error';

// Returns the typed body, or throws a 400 the error handler sends back.
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new AppError(400, 'invalid_body', z.prettifyError(result.error));
  }
  return result.data;
}
