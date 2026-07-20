import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { errorFields, logger } from '../utils/logger';

export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  // Validation errors from zod schema.parse() map to 400 (not 500) and are
  // logged at WARNING so they don't pollute error-based alerts.
  if (err instanceof ZodError) {
    logger.warn('http.validation_error', {
      method: req.method,
      path: req.originalUrl,
      issues: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
      })),
    });
    res.status(400).json({
      error: 'Invalid request payload',
      details: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }

  // Expected 4xx: logged at WARNING so anomalies (409 retry storms, 401
  // token mismatches) are visible in monitoring without paging as errors.
  if (err instanceof AppError) {
    logger.warn('http.app_error', {
      method: req.method,
      path: req.originalUrl,
      status: err.statusCode,
      errorMessage: err.message,
    });
    res.status(err.statusCode).json({
      error: err.message,
      details: err.details,
    });
    return;
  }

  logger.error('http.unhandled_error', {
    method: req.method,
    path: req.originalUrl,
    ...errorFields(err),
  });
  res.status(500).json({ error: 'Internal server error' });
}

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res, next).catch(next);
  };
}
