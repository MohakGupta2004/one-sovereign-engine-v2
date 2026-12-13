import { type AiClient, OpenAiClient } from './ai/openai-client';
import type { Config } from './config';
import { createPrismaClient } from './db/prisma';
import { createLogger } from './logger';
import { ApplicationController } from './modules/extract/application.controller';
import { ApplicationService } from './modules/extract/application.service';
import { CaseController } from './modules/extract/case.controller';
import { CaseService } from './modules/extract/case.service';
import { ExtractController } from './modules/extract/extract.controller';
import {
  type ExtractRepository,
  PrismaExtractRepository,
} from './modules/extract/extract.repository';
import {
  AnnualIncomeExtractor,
  ApplicationExtractor,
  AppraisalExtractor,
  CpsExtractor,
  CreditScoreExtractor,
  PnwExtractor,
} from './modules/extract/extractors';
import { FinancialRecordController } from './modules/extract/financial-record.controller';
import {
  type FinancialRecordRepository,
  PrismaFinancialRecordRepository,
} from './modules/extract/financial-record.repository';
import { FinancialRecordService } from './modules/extract/financial-record.service';
import { PropertyController } from './modules/extract/property.controller';
import {
  PrismaPropertyRepository,
  type PropertyRepository,
} from './modules/extract/property.repository';
import { PropertyService } from './modules/extract/property.service';
import { SummaryController } from './modules/summary/summary.controller';
import { SummaryService } from './modules/summary/summary.service';

// Tests pass in-memory repositories and fake AI clients here instead of the real ones.
export type Overrides = {
  extract?: ExtractRepository;
  financialRecord?: FinancialRecordRepository;
  property?: PropertyRepository;
  ai?: AiClient;
};

// The one place that creates objects. Every class gets what it needs through its constructor.
// To add a module: create its repository -> services -> controllers here, then mount its routes in app.ts.
// To add an extractor: create one class implementing Extractor and add one line to extractControllers below.
export function createContainer(config: Config, overrides: Overrides = {}) {
  const logger = createLogger(config);
  const prisma = createPrismaClient(config.DATABASE_URL);

  let ai: AiClient | null = null;
  if (overrides.ai) {
    ai = overrides.ai;
  } else if (config.OPENAI_API_KEY) {
    ai = new OpenAiClient(config.OPENAI_API_KEY);
  }

  let extractRepository: ExtractRepository = new PrismaExtractRepository(prisma);
  if (overrides.extract) extractRepository = overrides.extract;

  let financialRecordRepository: FinancialRecordRepository = new PrismaFinancialRecordRepository(
    prisma,
  );
  if (overrides.financialRecord) financialRecordRepository = overrides.financialRecord;

  let propertyRepository: PropertyRepository = new PrismaPropertyRepository(prisma);
  if (overrides.property) propertyRepository = overrides.property;

  const caseService = new CaseService(extractRepository);
  const applicationService = new ApplicationService(extractRepository);
  const financialRecordService = new FinancialRecordService(
    financialRecordRepository,
    extractRepository,
  );
  const propertyService = new PropertyService(propertyRepository, extractRepository);

  const caseController = new CaseController(caseService);
  const applicationController = new ApplicationController(applicationService);
  const financialRecordController = new FinancialRecordController(financialRecordService);
  const propertyController = new PropertyController(propertyService);

  const summaryService = new SummaryService(
    extractRepository,
    financialRecordRepository,
    propertyRepository,
  );
  const summaryController = new SummaryController(summaryService);

  const extractControllers = [
    new ExtractController(new ApplicationExtractor(ai, extractRepository)),
    new ExtractController(new PnwExtractor(ai, extractRepository, financialRecordRepository)),
    new ExtractController(new CreditScoreExtractor(ai, extractRepository)),
    new ExtractController(new AnnualIncomeExtractor(ai, extractRepository)),
    new ExtractController(new AppraisalExtractor(ai, extractRepository, propertyRepository)),
    new ExtractController(new CpsExtractor(ai, extractRepository, propertyRepository)),
  ];

  return {
    config,
    logger,
    prisma,
    ai,
    caseController,
    applicationController,
    financialRecordController,
    propertyController,
    summaryController,
    extractControllers,
  };
}

export type Container = ReturnType<typeof createContainer>;
