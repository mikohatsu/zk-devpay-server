/**
 * Protects POST /api/session/review (approve/reject after AI escalate).
 *
 * Compares `x-employer-api-key` to env EMPLOYER_API_KEY.
 * Despite the name, this is a **deploy-time service secret** (like INTERNAL_API_KEY),
 * not an employer's personal credential. Humans hit the web BFF with JWT;
 * only the BFF (or ops tooling) should hold this key.
 */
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
