import pino from 'pino';

import type { Config } from './config';

// Readable lines in development, JSON lines everywhere else.
export function createLogger(config: Config) {
  if (config.NODE_ENV === 'development') {
    return pino({ level: config.LOG_LEVEL, transport: { target: 'pino-pretty' } });
  }
  return pino({ level: config.LOG_LEVEL });
}

export type Logger = ReturnType<typeof createLogger>;
