import type { AiClient } from '../../src/ai/openai-client';
import { createApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { createContainer } from '../../src/container';
import type { ExtractRepository } from '../../src/modules/extract/extract.repository';
import { InMemoryExtractRepository } from './in-memory-extract-repository';

export const testConfig = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  // Never connected to: tests pass in-memory repositories instead.
  DATABASE_URL: 'postgresql://test@localhost:1/test',
});

// The real wiring, with an in-memory extract repository.
export function createTestApp(options: { extract?: ExtractRepository; ai?: AiClient } = {}) {
  const extract = options.extract ?? new InMemoryExtractRepository();
  const container = createContainer(testConfig, { extract, ai: options.ai });
  return createApp(container);
}

export { InMemoryExtractRepository };
