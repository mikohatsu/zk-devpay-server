import express from 'express';
import { assertRuntimeConfig, config } from './config';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { sessionRouter } from './routes/session.routes';
import { internalRouter } from './routes/internal.routes';
import { startJobSweeper } from './services/jobSweeper';
import { errorFields, logger } from './utils/logger';

// Last-resort process-level handlers: without these, async leaks kill the
// container with no trace in Cloud Logging.
process.on('unhandledRejection', (reason) => {
  logger.error('process.unhandled_rejection', errorFields(reason));
});
process.on('uncaughtException', (error) => {
  logger.critical('process.uncaught_exception', errorFields(error));
  process.exit(1);
});

assertRuntimeConfig();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(requestLogger);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'zk-devpay-server' });
});

app.use('/api/session', sessionRouter);
// V2 (TEE) only: job pull + result callback endpoints for the Confidential
// Space workload. Harmless when VERIFIER_MODE=http (no jobs exist).
app.use('/api/internal', internalRouter);

app.use(errorHandler);

// V2 (TEE) only: periodically detect jobs whose Confidential VM never called
// back (boot failure, crash) and unblock their sessions. See jobSweeper.ts.
if (config.verifierMode === 'tee') {
  startJobSweeper();
}

app.listen(config.port, () => {
  logger.info('server.started', { port: config.port, verifierMode: config.verifierMode });
});
