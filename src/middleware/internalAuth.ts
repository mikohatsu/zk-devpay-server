// Optional service-to-service guard for the web BFF -> core API path.
//
// When INTERNAL_API_KEY is set, register/settle must carry a matching
// x-internal-api-key header. Unset (local development / standalone PoC)
// the guard is a no-op. POST /api/session/log intentionally stays open:
// the local zk-devpay-client posts encrypted prompts to it directly (E2EE).
import { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { AppError } from './errorHandler';

export function internalAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!config.internalApiKey) {
    next();
    return;
  }
  if (req.headers['x-internal-api-key'] !== config.internalApiKey) {
    next(new AppError(401, 'Invalid internal API key'));
    return;
  }
  next();
}
