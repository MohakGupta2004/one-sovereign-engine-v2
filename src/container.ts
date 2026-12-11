import { type AiClient, OpenAiClient } from './ai/openai-client';
import type { Config } from './config';
import { createPrismaClient } from './db/prisma';
import { createLogger } from './logger';
import { ExtractController } from './modules/extract/extract.controller';
import {
  type ExtractRepository,
  PrismaExtractRepository,
} from './modules/extract/extract.repository';
import { ExtractService } from './modules/extract/extract.service';
import { ApplicationExtractor } from './modules/extract/extractors';

// Tests pass in-memory repositories and fake AI clients here instead of the real ones.
export type Overrides = {
  extract?: ExtractRepository;
  ai?: AiClient;
};

// The one place that creates objects. Every class gets what it needs through its constructor.
// To add a module: create its repository -> service -> controller here, then mount its routes in app.ts.
export function createContainer(config: Config, overrides: Overrides = {}) {
  const logger = createLogger(config);
  const prisma = createPrismaClient(config.DATABASE_URL);

  let ai: AiClient | null = null;
  if (overrides.ai) {
    ai = overrides.ai;
  } else if (config.OPENAI_API_KEY) {
    ai = new OpenAiClient(config.OPENAI_API_KEY);
  }

  let applicationExtractor: ApplicationExtractor | null = null;
  if (ai) applicationExtractor = new ApplicationExtractor(ai);

  let extractRepository: ExtractRepository = new PrismaExtractRepository(prisma);
  if (overrides.extract) extractRepository = overrides.extract;

  const extractService = new ExtractService(extractRepository, applicationExtractor);
  const extractController = new ExtractController(extractService);

  return { config, logger, prisma, ai, extractController };
}

export type Container = ReturnType<typeof createContainer>;
