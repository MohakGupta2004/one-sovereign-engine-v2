import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';

import type { Container } from './container';
import { errorHandler, notFound } from './middleware/error-handler';
import { authRoutes } from './modules/auth/auth.routes';
import { requireRole } from './modules/auth/require-auth';
import { borrowerRoutes } from './modules/borrower/borrower.routes';
import { consentRoutes } from './modules/consent/consent.routes';
import { documentRoutes, notificationRoutes } from './modules/documents/documents.routes';
import { emailChangeRoutes } from './modules/email-change/email-change.routes';
import { extractRoutes } from './modules/extract/extract.routes';
import { intakeRoutes } from './modules/intake/intake.routes';
import { pictureRoutes } from './modules/pictures/pictures.routes';
import { summaryRoutes } from './modules/summary/summary.routes';

export function createApp(container: Container) {
  const app = express();

  app.use(
    pinoHttp({
      logger: container.logger,
      genReqId: (req, res) => {
        const id = randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      // Only method, path and status: never headers (tokens, cookies) or bodies.
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: container.config.CORS_ORIGIN, credentials: true }));
  app.use(compression() as unknown as express.RequestHandler);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/v1/health', (req, res) => {
    res.json({ status: 'ok' });
  });
  const secret = container.config.JWT_SECRET;
  const brokerOnly = requireRole(secret, 'broker');

  app.use('/api/v1/auth', authRoutes(container.authController, secret));
  app.use(
    '/api/v1/borrower',
    borrowerRoutes(
      container.borrowerController,
      container.documentController,
      container.consentController,
      container.emailChangeController,
      secret,
    ),
  );
  app.use('/api/v1/cases', brokerOnly, documentRoutes(container.documentController));
  app.use('/api/v1/cases', brokerOnly, pictureRoutes(container.pictureController));
  app.use('/api/v1/cases', brokerOnly, consentRoutes(container.consentController));
  app.use(
    '/api/v1/notifications',
    brokerOnly,
    notificationRoutes(container.notificationController),
  );
  app.use('/api/v1/intakes', brokerOnly, intakeRoutes(container.intakeController));
  app.use('/api/v1/email-changes', brokerOnly, emailChangeRoutes(container.emailChangeController));
  app.use(
    '/api/v1/extract',
    brokerOnly,
    extractRoutes(
      container.caseController,
      container.applicationController,
      container.financialRecordController,
      container.propertyController,
      container.extractControllers,
    ),
  );
  app.use('/api/v1/executive-summary', brokerOnly, summaryRoutes(container.summaryController));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
