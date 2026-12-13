import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';

import type { Container } from './container';
import { errorHandler, notFound } from './middleware/error-handler';
import { extractRoutes } from './modules/extract/extract.routes';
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
  app.use(express.json());

  app.get('/api/v1/health', (req, res) => {
    res.json({ status: 'ok' });
  });
  app.use(
    '/api/v1/extract',
    extractRoutes(
      container.caseController,
      container.applicationController,
      container.financialRecordController,
      container.propertyController,
      container.extractControllers,
    ),
  );
  app.use('/api/v1/executive-summary', summaryRoutes(container.summaryController));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
