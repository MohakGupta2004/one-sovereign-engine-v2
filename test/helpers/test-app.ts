import type { AiClient } from '../../src/ai/openai-client';
import { createApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { createContainer } from '../../src/container';
import type { ExtractRepository } from '../../src/modules/extract/extract.repository';
import type { PropertyRepository } from '../../src/modules/extract/property.repository';
import { InMemoryExtractRepository } from './in-memory-extract-repository';
import { InMemoryPropertyRepository } from './in-memory-property-repository';

export const testConfig = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  // Never connected to: tests pass in-memory repositories instead.
  DATABASE_URL: 'postgresql://test@localhost:1/test',
});

// The real wiring, with in-memory repositories.
export function createTestApp(
  options: { extract?: ExtractRepository; property?: PropertyRepository; ai?: AiClient } = {},
) {
  const extract = options.extract ?? new InMemoryExtractRepository();
  const property = options.property ?? new InMemoryPropertyRepository();
  const container = createContainer(testConfig, { extract, property, ai: options.ai });
  return createApp(container);
}

export { InMemoryExtractRepository, InMemoryPropertyRepository };
