import { type AiClient, OpenAiClient } from './ai/openai-client';
import type { Config } from './config';
import { createPrismaClient } from './db/prisma';
import { createLogger } from './logger';
import { AuthMiddleware } from './middleware/auth.middleware';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { TokenService } from './modules/auth/token.service';
import { PrismaUserRepository, type UserRepository } from './modules/auth/user.repository';

// Tests pass in-memory repositories here instead of the Prisma ones.
export type RepositoryOverrides = {
  users?: UserRepository;
};

// The one place that creates objects. Every class gets what it needs through its constructor.
// To add a module: create its repository -> service -> controller here, then mount its routes in app.ts.
export function createContainer(config: Config, overrides: RepositoryOverrides = {}) {
  const logger = createLogger(config);
  const prisma = createPrismaClient(config.DATABASE_URL);

  let ai: AiClient | null = null;
  if (config.OPENAI_API_KEY) {
    ai = new OpenAiClient(config.OPENAI_API_KEY);
  }

  let userRepository: UserRepository = new PrismaUserRepository(prisma);
  if (overrides.users) {
    userRepository = overrides.users;
  }
  const tokenService = new TokenService(config.JWT_SECRET);
  const authService = new AuthService(userRepository, tokenService);
  const authController = new AuthController(authService);
  const authMiddleware = new AuthMiddleware(tokenService);

  return { config, logger, prisma, ai, authController, authMiddleware };
}

export type Container = ReturnType<typeof createContainer>;
