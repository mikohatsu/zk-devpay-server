import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { authenticate, createUser, toPublicUser } from '../services/user.service';
import {
  issueRefreshToken,
  revokeRefreshToken,
  rotateRefreshToken,
  signAccessToken,
} from '../services/token.service';
import { getUser } from '../services/user.service';
import { config } from '../config';
import { logger } from '../utils/logger';

const REFRESH_COOKIE = 'zk_refresh';

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  role: z.enum(['developer', 'employer']),
  displayName: z.string().min(1).max(60),
  walletAddress: z.string().min(32).max(64).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function setRefreshCookie(res: import('express').Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: config.refreshTokenTtlDays * 86_400_000,
  });
}

export const authRouter = Router();

authRouter.post(
  '/signup',
  asyncHandler(async (req, res) => {
    const body = signupSchema.parse(req.body);
    const user = await createUser(body);
    const refresh = await issueRefreshToken(user.userId);
    setRefreshCookie(res, refresh);
    logger.info('auth.signup', { userId: user.userId, role: user.role });
    res.status(201).json({
      accessToken: signAccessToken(user.userId, user.role),
      user: toPublicUser(user),
    });
  })
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const body = loginSchema.parse(req.body);
    const user = await authenticate(body.email, body.password);
    const refresh = await issueRefreshToken(user.userId);
    setRefreshCookie(res, refresh);
    logger.info('auth.login', { userId: user.userId, role: user.role });
    res.json({
      accessToken: signAccessToken(user.userId, user.role),
      user: toPublicUser(user),
    });
  })
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (!token) {
      throw new AppError(401, 'Missing refresh token');
    }
    const { userId, newToken } = await rotateRefreshToken(token);
    const user = await getUser(userId);
    setRefreshCookie(res, newToken);
    res.json({
      accessToken: signAccessToken(user.userId, user.role),
      user: toPublicUser(user),
    });
  })
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (token) {
      await revokeRefreshToken(token);
    }
    res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
    res.json({ status: 'logged_out' });
  })
);
