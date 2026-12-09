import { createApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { createContainer } from '../../src/container';
import type { UserRepository } from '../../src/modules/auth/user.repository';
import { InMemoryUserRepository } from './in-memory-user-repository';

export const testConfig = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  // Never connected to: tests pass in-memory repositories instead.
  DATABASE_URL: 'postgresql://test@localhost:1/test',
  JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
});

// The real wiring, with an in-memory user repository.
export function createTestApp(users: UserRepository = new InMemoryUserRepository()) {
  const container = createContainer(testConfig, { users });
  return createApp(container);
}
