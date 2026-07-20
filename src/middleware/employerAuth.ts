import { NextFunction, Request, Response } from 'express';
import { assertEmployerAuthConfig, config } from '../config';
import { AppError } from './errorHandler';

export function employerAuth(req: Request, _res: Response, next: NextFunction): void {
  assertEmployerAuthConfig();
  const apiKey = req.header('x-employer-api-key');
  if (!apiKey || apiKey !== config.employerApiKey) {
    next(new AppError(401, 'Unauthorized employer API key'));
    return;
  }
  next();
}
