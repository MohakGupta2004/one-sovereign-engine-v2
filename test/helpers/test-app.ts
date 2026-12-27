import type { AiClient } from '../../src/ai/openai-client';
import { createApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { createContainer } from '../../src/container';
import type { Mailer } from '../../src/mail/mailer';
import type { AuthRepository } from '../../src/modules/auth/auth.repository';
import { signToken } from '../../src/modules/auth/token';
import type { BorrowerRepository } from '../../src/modules/borrower/borrower.repository';
import type { ConsentRepository } from '../../src/modules/consent/consent.repository';
import type { DocumentRepository } from '../../src/modules/documents/documents.repository';
import type { EmailChangeRepository } from '../../src/modules/email-change/email-change.repository';
import type { ExtractRepository } from '../../src/modules/extract/extract.repository';
import type { FinancialRecordRepository } from '../../src/modules/extract/financial-record.repository';
import type { PropertyRepository } from '../../src/modules/extract/property.repository';
import type { IntakeRepository } from '../../src/modules/intake/intake.repository';
import type { PictureRepository } from '../../src/modules/pictures/picture.repository';
import type { DocumentStorage } from '../../src/storage/document-storage';
import { InMemoryConsentRepository } from './in-memory-consent-repository';
import { InMemoryDocumentRepository } from './in-memory-document-repository';
import { InMemoryDocumentStorage } from './in-memory-document-storage';
import { InMemoryExtractRepository } from './in-memory-extract-repository';
import { InMemoryFinancialRecordRepository } from './in-memory-financial-record-repository';
import { InMemoryPictureRepository } from './in-memory-picture-repository';
import { InMemoryPropertyRepository } from './in-memory-property-repository';

export const testConfig = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  // Never connected to: tests pass in-memory repositories instead.
  DATABASE_URL: 'postgresql://test@localhost:1/test',
  JWT_SECRET: 'test-secret-test-secret-123',
});

export function brokerAuth() {
  return 'Bearer ' + signToken(testConfig.JWT_SECRET, { sub: 'test-broker', role: 'broker' });
}

export function borrowerAuth(borrowerId = 'test-borrower') {
  return 'Bearer ' + signToken(testConfig.JWT_SECRET, { sub: borrowerId, role: 'borrower' });
}

// The real wiring, with in-memory repositories.
export function createTestApp(
  options: {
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
  } = {},
) {
  const extract = options.extract ?? new InMemoryExtractRepository();
  const financialRecord = options.financialRecord ?? new InMemoryFinancialRecordRepository();
  const property = options.property ?? new InMemoryPropertyRepository();
  const documents =
    options.documents ?? new InMemoryDocumentRepository(extract as InMemoryExtractRepository);
  const consent =
    options.consent ?? new InMemoryConsentRepository(documents as InMemoryDocumentRepository);
  const storage = options.storage ?? new InMemoryDocumentStorage();
  const pictures = options.pictures ?? new InMemoryPictureRepository();
  const container = createContainer(testConfig, {
    extract,
    financialRecord,
    property,
    ai: options.ai,
    auth: options.auth,
    borrower: options.borrower,
    intake: options.intake,
    emailChange: options.emailChange,
    documents,
    consent,
    pictures,
    storage,
    mailer: options.mailer,
  });
  return createApp(container);
}

export {
  InMemoryConsentRepository,
  InMemoryDocumentRepository,
  InMemoryDocumentStorage,
  InMemoryExtractRepository,
  InMemoryFinancialRecordRepository,
  InMemoryPictureRepository,
  InMemoryPropertyRepository,
};
