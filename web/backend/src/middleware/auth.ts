import { NextFunction, Request, Response } from 'express';
import { AppError, asyncHandler } from './errorHandler';
import { verifyAccessToken, resolveDeviceToken } from '../services/token.service';
import { UserRole } from '../types/web.types';

declare module 'express-serve-static-core' {
  interface Request {
    /** Human browser session — set by requireAuth (JWT access token). */
    auth?: { userId: string; role: UserRole };
    /** Linked desktop client — set by requireDeviceToken (x-device-token). */
    deviceUserId?: string;
  }
}

/** Browser SPA auth: Authorization Bearer access JWT (~15 min). */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) {
    next(new AppError(401, 'Missing access token'));
    return;
  }
  const payload = verifyAccessToken(header.slice(7));
  req.auth = { userId: payload.sub, role: payload.role };
  next();
}

export function requireRole(role: UserRole) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new AppError(401, 'Missing access token'));
      return;
    }
    if (req.auth.role !== role) {
      next(new AppError(403, `This action requires the ${role} role`));
      return;
    }
    next();
  };
}

/**
 * Desktop client auth: opaque device token in `x-device-token`.
 * Issued by exchanging a My Page 6-digit code; only the hash is stored.
 */
export const requireDeviceToken = asyncHandler(async (req, _res, next) => {
  const token = req.headers['x-device-token'];
  if (typeof token !== 'string' || !token) {
    throw new AppError(401, 'Missing x-device-token header');
  }
  req.deviceUserId = await resolveDeviceToken(token);
  next();
});
