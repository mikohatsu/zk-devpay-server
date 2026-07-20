import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import { assertRuntimeConfig, config } from './config';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { authRouter } from './routes/auth.routes';
import { meRouter } from './routes/me.routes';
import { jobsRouter } from './routes/jobs.routes';
import { clientRouter } from './routes/client.routes';
import { paymentsRouter } from './routes/payments.routes';
import { startUsageFlusher } from './services/usage.store';
import { errorFields, logger } from './utils/logger';

process.on('unhandledRejection', (reason) => {
  logger.error('process.unhandled_rejection', errorFields(reason));
});
process.on('uncaughtException', (error) => {
  logger.critical('process.uncaught_exception', errorFields(error));
  process.exit(1);
});

assertRuntimeConfig();

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(requestLogger);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'zk-devpay-web-backend' });
});

app.use('/api/auth', authRouter);
app.use('/api/me', meRouter);
app.use('/api/jobs', jobsRouter);
app.use('/api/client', clientRouter);
app.use('/api/payments', paymentsRouter);

// Production single-container mode: serve the built React app. In local dev
// the Vite dev server proxies /api here instead (see frontend/vite.config.ts).
if (config.frontendDist) {
  const dist = path.resolve(config.frontendDist);
  app.use(express.static(dist));
  app.get(/^(?!\/api|\/health).*/, (_req, res) => {
    res.sendFile(path.join(dist, 'index.html'));
  });
}

app.use(errorHandler);

startUsageFlusher();

app.listen(config.port, () => {
  logger.info('server.started', {
    port: config.port,
    coreApiUrl: config.coreApiUrl,
    usageBackend: config.redisUrl ? 'redis' : 'memory',
    paymentsMock: config.paymentsMock,
  });
});
