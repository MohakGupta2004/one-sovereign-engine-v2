import { createApp } from './app';
import { loadConfig } from './config';
import { createContainer } from './container';

// Bun loads .env into process.env on its own.
const config = loadConfig(process.env);
const container = createContainer(config);
// Creates the first broker login if there is none yet.
await container.authService.ensureBroker();
// A step still RUNNING here was cut off by a restart.
await container.pipelineService.failInterruptedSteps();
const app = createApp(container);
const logger = container.logger;

const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'server started');
});

// Finish in-flight requests and file deletes, then close the database pool.
function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  server.close(async () => {
    await container.documentService.waitForCleanups();
    await container.prisma.$disconnect();
    process.exit(0);
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
