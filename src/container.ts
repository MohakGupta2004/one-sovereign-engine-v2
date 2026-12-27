import { type AiClient, OpenAiClient } from './ai/openai-client';
import type { Config } from './config';
import { createPrismaClient } from './db/prisma';
import { createLogger } from './logger';
import { type Mailer, ResendMailer } from './mail/mailer';
import { AuthController } from './modules/auth/auth.controller';
import { type AuthRepository, PrismaAuthRepository } from './modules/auth/auth.repository';
import { AuthService } from './modules/auth/auth.service';
import { BorrowerController } from './modules/borrower/borrower.controller';
import {
  type BorrowerRepository,
  PrismaBorrowerRepository,
} from './modules/borrower/borrower.repository';
import { BorrowerService } from './modules/borrower/borrower.service';
import { consentSealKey } from './modules/consent/consent-record';
import { ConsentController } from './modules/consent/consent.controller';
import {
  type ConsentRepository,
  PrismaConsentRepository,
} from './modules/consent/consent.repository';
import { ConsentService } from './modules/consent/consent.service';
import { DocumentController } from './modules/documents/document.controller';
import { DocumentService } from './modules/documents/document.service';
import {
  type DocumentRepository,
  PrismaDocumentRepository,
} from './modules/documents/documents.repository';
import { NotificationController } from './modules/documents/notification.controller';
import { NotificationService } from './modules/documents/notification.service';
import { PipelineService } from './modules/documents/pipeline.service';
import { EmailChangeController } from './modules/email-change/email-change.controller';
import {
  type EmailChangeRepository,
  PrismaEmailChangeRepository,
} from './modules/email-change/email-change.repository';
import { EmailChangeService } from './modules/email-change/email-change.service';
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
  BuilderBioExtractor,
  ConstructionBudgetExtractor,
  CpsExtractor,
  CreditScoreExtractor,
  MortgageStatementExtractor,
  PnwExtractor,
  RentScheduleExtractor,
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
import { IntakeController } from './modules/intake/intake.controller';
import { type IntakeRepository, PrismaIntakeRepository } from './modules/intake/intake.repository';
import { IntakeService } from './modules/intake/intake.service';
import { PictureController } from './modules/pictures/picture.controller';
import {
  type PictureRepository,
  PrismaPictureRepository,
} from './modules/pictures/picture.repository';
import { PictureService } from './modules/pictures/picture.service';
import { DealStoryService } from './modules/summary/deal-story.service';
import { SummaryController } from './modules/summary/summary.controller';
import { SummaryService } from './modules/summary/summary.service';
import { type DocumentStorage, GcsDocumentStorage } from './storage/document-storage';

// Tests pass in-memory repositories and fake AI clients here instead of the real ones.
export type Overrides = {
  extract?: ExtractRepository;
  financialRecord?: FinancialRecordRepository;
  property?: PropertyRepository;
  ai?: AiClient;
  auth?: AuthRepository;
  borrower?: BorrowerRepository;
  intake?: IntakeRepository;
  emailChange?: EmailChangeRepository;
  documents?: DocumentRepository;
  consent?: ConsentRepository;
  pictures?: PictureRepository;
  storage?: DocumentStorage;
  mailer?: Mailer;
};

// The one place that creates objects. Every class gets what it needs through its constructor.
// To add a module: create its repository -> services -> controllers here, then mount its routes in app.ts.
// To add an extractor: create one class implementing Extractor and add it to extractControllers below.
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

  let authRepository: AuthRepository = new PrismaAuthRepository(prisma);
  if (overrides.auth) authRepository = overrides.auth;

  let borrowerRepository: BorrowerRepository = new PrismaBorrowerRepository(prisma);
  if (overrides.borrower) borrowerRepository = overrides.borrower;

  let intakeRepository: IntakeRepository = new PrismaIntakeRepository(prisma);
  if (overrides.intake) intakeRepository = overrides.intake;

  let emailChangeRepository: EmailChangeRepository = new PrismaEmailChangeRepository(prisma);
  if (overrides.emailChange) emailChangeRepository = overrides.emailChange;

  let documentRepository: DocumentRepository = new PrismaDocumentRepository(prisma);
  if (overrides.documents) documentRepository = overrides.documents;

  let consentRepository: ConsentRepository = new PrismaConsentRepository(prisma);
  if (overrides.consent) consentRepository = overrides.consent;

  let pictureRepository: PictureRepository = new PrismaPictureRepository(prisma);
  if (overrides.pictures) pictureRepository = overrides.pictures;

  let storage: DocumentStorage | null = null;
  if (overrides.storage) {
    storage = overrides.storage;
  } else if (config.GCS_BUCKET && config.GCS_ACCESS_KEY_ID && config.GCS_SECRET_ACCESS_KEY) {
    storage = new GcsDocumentStorage(
      config.GCS_BUCKET,
      config.GCS_ACCESS_KEY_ID,
      config.GCS_SECRET_ACCESS_KEY,
    );
  }

  let mailer: Mailer | null = null;
  if (overrides.mailer) {
    mailer = overrides.mailer;
  } else if (config.RESEND_API_KEY && config.EMAIL_FROM) {
    mailer = new ResendMailer(config.RESEND_API_KEY, config.EMAIL_FROM);
  }

  // Shared by the upload routes and the document pipeline.
  const applicationExtractor = new ApplicationExtractor(ai, extractRepository, logger);
  const pnwExtractor = new PnwExtractor(ai, extractRepository, financialRecordRepository);
  const creditScoreExtractor = new CreditScoreExtractor(ai, extractRepository);
  const annualIncomeExtractor = new AnnualIncomeExtractor(ai, extractRepository);
  const appraisalExtractor = new AppraisalExtractor(ai, extractRepository, propertyRepository);
  const cpsExtractor = new CpsExtractor(ai, extractRepository, propertyRepository);
  const mortgageStatementExtractor = new MortgageStatementExtractor(
    ai,
    extractRepository,
    propertyRepository,
  );
  const rentScheduleExtractor = new RentScheduleExtractor(
    ai,
    extractRepository,
    propertyRepository,
  );
  const constructionBudgetExtractor = new ConstructionBudgetExtractor(ai, extractRepository);
  const builderBioExtractor = new BuilderBioExtractor(ai, extractRepository);

  const pipelineExtractors = {
    application: applicationExtractor,
    appraisal: appraisalExtractor,
    creditBureau: creditScoreExtractor,
    annualIncome: annualIncomeExtractor,
    netWorth: pnwExtractor,
    purchaseContract: cpsExtractor,
    mortgageStatement: mortgageStatementExtractor,
    rentSchedule: rentScheduleExtractor,
    constructionBudget: constructionBudgetExtractor,
    builderBio: builderBioExtractor,
  };
  const summaryService = new SummaryService(
    extractRepository,
    financialRecordRepository,
    propertyRepository,
  );
  const dealStoryService = new DealStoryService(
    ai,
    summaryService,
    extractRepository,
    documentRepository,
    storage,
    logger,
  );
  const pictureService = new PictureService(
    pictureRepository,
    ai,
    storage,
    extractRepository,
    propertyRepository,
    documentRepository,
    logger,
  );
  const pipelineService = new PipelineService(
    documentRepository,
    storage,
    pipelineExtractors,
    dealStoryService,
    pictureService,
    logger,
  );
  const documentService = new DocumentService(documentRepository, storage, pipelineService, logger);
  const documentController = new DocumentController(documentService, pipelineService);
  const consentController = new ConsentController(
    new ConsentService(
      documentRepository,
      consentRepository,
      storage,
      mailer,
      consentSealKey(config),
      logger,
      config.BORROWER_APP_URL,
    ),
  );
  const notificationController = new NotificationController(
    new NotificationService(documentRepository),
  );

  const authService = new AuthService(authRepository, config);
  const authController = new AuthController(authService);
  const borrowerController = new BorrowerController(new BorrowerService(borrowerRepository));
  const intakeService = new IntakeService(
    intakeRepository,
    mailer,
    config.BORROWER_APP_URL,
    logger,
  );
  const intakeController = new IntakeController(intakeService);
  const emailChangeController = new EmailChangeController(
    new EmailChangeService(emailChangeRepository, intakeService, logger),
  );

  const caseService = new CaseService(extractRepository, documentService, pictureService);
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

  const summaryController = new SummaryController(summaryService, pipelineService);

  const pictureController = new PictureController(pictureService, pipelineService);

  const extractControllers = [
    new ExtractController(applicationExtractor),
    new ExtractController(pnwExtractor),
    new ExtractController(creditScoreExtractor),
    new ExtractController(annualIncomeExtractor),
    new ExtractController(appraisalExtractor),
    new ExtractController(cpsExtractor),
    new ExtractController(mortgageStatementExtractor),
    new ExtractController(rentScheduleExtractor),
    new ExtractController(constructionBudgetExtractor),
    new ExtractController(builderBioExtractor),
  ];

  return {
    config,
    logger,
    prisma,
    ai,
    authService,
    authController,
    borrowerController,
    intakeController,
    emailChangeController,
    caseController,
    applicationController,
    financialRecordController,
    propertyController,
    summaryController,
    documentService,
    documentController,
    pictureController,
    consentController,
    notificationController,
    pipelineService,
    extractControllers,
  };
}

export type Container = ReturnType<typeof createContainer>;
