// Local zk-devpay-client sync API.
//
// The PyQt client authenticates with a device token obtained once by
// exchanging a 6-digit device code the developer generated on My Page.
// It then pulls its current assignment (core session + vended public key)
// and heartbeats token usage every ~30 s while working.
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { requireDeviceToken } from '../middleware/auth';
import { exchangeDeviceCode, revokeDeviceToken } from '../services/token.service';
import { getJob, listJobs, touchWorking } from '../services/job.service';
import { getUser, toPublicUser } from '../services/user.service';
import { usageStore } from '../services/usage.store';
import { config } from '../config';
import { logger } from '../utils/logger';

const linkSchema = z.object({ deviceCode: z.string().regex(/^\d{6}$/) });

const usageSchema = z.object({
  jobId: z.string().min(1),
  totalTokens: z.number().int().nonnegative(),
});

export const clientRouter = Router();

clientRouter.post(
  '/link',
  asyncHandler(async (req, res) => {
    const body = linkSchema.parse(req.body);
    const deviceToken = await exchangeDeviceCode(body.deviceCode);
    logger.info('client.linked', {});
    res.json({ deviceToken });
  })
);

/** Profile for the linked device UI (display name / email / wallet). */
clientRouter.get(
  '/me',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const user = await getUser(req.deviceUserId!);
    res.json(toPublicUser(user));
  })
);

/** Client-initiated unlink: revokes this device token server-side. */
clientRouter.post(
  '/unlink',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const token = req.headers['x-device-token'] as string;
    await revokeDeviceToken(token);
    logger.info('client.unlinked', { userId: req.deviceUserId });
    res.json({ status: 'unlinked' });
  })
);

clientRouter.get(
  '/assignment',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const jobs = await listJobs({ developerId: req.deviceUserId! });
    const active = jobs.find((j) =>
      ['assigned', 'working', 'submitted', 'verifying', 'pending_review'].includes(j.status)
    );
    if (!active) {
      res.json({ assignment: null });
      return;
    }

    const live = await usageStore.get(active.jobId);
    const totalTokens =
      live?.totalTokens ?? active.lastUsageSync?.totalTokens ?? 0;
    const user = await getUser(req.deviceUserId!);

    res.json({
      assignment: {
        jobId: active.jobId,
        title: active.title,
        githubRepo: active.githubRepo,
        issueId: active.issueId,
        status: active.status,
        coreSessionId: active.coreSessionId ?? null,
        rsaPublicKeyPem: active.rsaPublicKeyPem ?? null,
        coreApiUrl: config.coreApiUrl,
        workStartedAt: active.workStartedAt
          ? active.workStartedAt.toDate().toISOString()
          : null,
        totalTokens,
        workBudgetUsdc:
          typeof active.workBudgetUsdc === 'number'
            ? active.workBudgetUsdc
            : active.budgetUsdc,
        tokenRateUsdcPer1k: active.tokenRateUsdcPer1k ?? 0,
        tokenBudgetUsdc: active.tokenBudgetUsdc ?? 0,
        budgetUsdc: active.budgetUsdc,
        requireMetering: Boolean(active.requireMetering),
        meteringMode: user.meteringMode ?? 'off',
      },
    });
  })
);

const meteringSchema = z.object({
  meteringMode: z.enum(['off', 'basic', 'deep']),
  /** Required the first time mode becomes deep (local CA / MITM consent). */
  deepMeteringConsent: z.boolean().optional(),
});

/** Sync metering preference from the desktop client → web_users. */
clientRouter.patch(
  '/metering',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const body = meteringSchema.parse(req.body);
    const { Timestamp } = await import('@google-cloud/firestore');
    const { updateProfile } = await import('../services/user.service');
    const patch: Parameters<typeof updateProfile>[1] = {
      meteringMode: body.meteringMode,
    };
    if (body.meteringMode === 'deep') {
      if (!body.deepMeteringConsent) {
        const existing = await getUser(req.deviceUserId!);
        if (!existing.deepMeteringConsentAt) {
          throw new AppError(
            400,
            'Deep metering requires consent (local CA / system proxy)'
          );
        }
      } else {
        patch.deepMeteringConsentAt = Timestamp.now();
      }
    } else {
      patch.deepMeteringConsentAt = null;
    }
    const user = await updateProfile(req.deviceUserId!, patch);
    res.json({
      meteringMode: user.meteringMode ?? 'off',
      deepMeteringConsentAt: user.deepMeteringConsentAt
        ? user.deepMeteringConsentAt.toDate().toISOString()
        : null,
    });
  })
);

/**
 * Live token heartbeat (~30s). Volatile (Redis/memory); authoritative count
 * is still core session.accumulatedTokens at settle. Rejected when metering
 * is off — work-only jobs use assignment status, not usage posts.
 */
clientRouter.post(
  '/usage',
  requireDeviceToken,
  asyncHandler(async (req, res) => {
    const body = usageSchema.parse(req.body);
    const job = await getJob(body.jobId);
    if (job.assignedDeveloperId !== req.deviceUserId) {
      throw new AppError(403, 'Job is not assigned to this device');
    }
    if (job.status !== 'assigned' && job.status !== 'working') {
      throw new AppError(409, `Job is not in progress (status: ${job.status})`);
    }
    const user = await getUser(req.deviceUserId!);
    const mode = user.meteringMode ?? 'off';
    if (job.requireMetering && mode === 'off') {
      throw new AppError(403, 'This job requires AI metering (basic or deep)');
    }
    if (mode === 'off') {
      throw new AppError(403, 'Metering is off — enable basic/deep to report usage');
    }
    await usageStore.set(body.jobId, body.totalTokens);
    await touchWorking(body.jobId);
    res.json({ status: 'synced' });
  })
);
