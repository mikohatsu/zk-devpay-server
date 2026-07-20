import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { getUser, toPublicUser, updateProfile } from '../services/user.service';
import {
  createDeviceCode,
  getDeviceCodeStatus,
  listDeviceSessions,
  revokeAllDeviceSessions,
  revokeDeviceSession,
} from '../services/token.service';
import { Timestamp } from '@google-cloud/firestore';

const patchSchema = z.object({
  displayName: z.string().min(1).max(60).optional(),
  walletAddress: z.string().min(32).max(64).optional(),
  slackChannelId: z.string().max(30).optional(),
  meteringMode: z.enum(['off', 'basic', 'deep']).optional(),
  deepMeteringConsent: z.boolean().optional(),
});

export const meRouter = Router();
meRouter.use(requireAuth);

meRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = await getUser(req.auth!.userId);
    res.json(toPublicUser(user));
  })
);

meRouter.patch(
  '/',
  asyncHandler(async (req, res) => {
    const body = patchSchema.parse(req.body);
    const patch: Parameters<typeof updateProfile>[1] = {
      displayName: body.displayName,
      walletAddress: body.walletAddress,
      slackChannelId: body.slackChannelId,
      meteringMode: body.meteringMode,
    };
    if (body.meteringMode === 'deep' && body.deepMeteringConsent) {
      patch.deepMeteringConsentAt = Timestamp.now();
    }
    if (body.meteringMode && body.meteringMode !== 'deep') {
      patch.deepMeteringConsentAt = null;
    }
    if (body.meteringMode === 'deep' && !body.deepMeteringConsent) {
      const existing = await getUser(req.auth!.userId);
      if (!existing.deepMeteringConsentAt) {
        const { AppError } = await import('../middleware/errorHandler');
        throw new AppError(
          400,
          'Deep metering requires consent (local CA / system proxy). Set deepMeteringConsent: true.'
        );
      }
    }
    const user = await updateProfile(req.auth!.userId, patch);
    res.json(toPublicUser(user));
  })
);

// 6-digit code (5 min TTL) the developer types into / deep-links to the local
// zk-devpay-client, which exchanges it for a long-lived device token.
meRouter.post(
  '/device-code',
  asyncHandler(async (req, res) => {
    const result = await createDeviceCode(req.auth!.userId);
    res.json(result);
  })
);

// Polled by My Page while a code is displayed — flips to used when the client links.
meRouter.get(
  '/device-code/:code/status',
  asyncHandler(async (req, res) => {
    const status = await getDeviceCodeStatus(req.params.code, req.auth!.userId);
    res.json(status);
  })
);

meRouter.get(
  '/devices',
  asyncHandler(async (req, res) => {
    const devices = await listDeviceSessions(req.auth!.userId);
    res.json({ linked: devices.length > 0, devices });
  })
);

meRouter.delete(
  '/devices/:authSessionId',
  asyncHandler(async (req, res) => {
    await revokeDeviceSession(req.auth!.userId, req.params.authSessionId);
    res.json({ status: 'revoked' });
  })
);

meRouter.delete(
  '/devices',
  asyncHandler(async (req, res) => {
    const revoked = await revokeAllDeviceSessions(req.auth!.userId);
    res.json({ status: 'revoked', count: revoked });
  })
);
