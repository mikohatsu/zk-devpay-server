// Lightweight HTTP access logging so every pipeline entry point
// (register / log / settle / review / internal callbacks) is observable
// per request with latency, without an external dependency.
import { NextFunction, Request, Response } from 'express';
import { logger } from '../utils/logger';

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  // Skip health checks to keep logs queryable.
  if (req.path === '/health') {
    next();
    return;
  }

  const startedAt = Date.now();
  res.on('finish', () => {
    logger.info('http.request', {
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
    });
  });
  next();
}
