import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { employerAuth } from '../middleware/employerAuth';
import { internalAuth } from '../middleware/internalAuth';
import { appendEncryptedLog, getSession } from '../services/session.service';
import {
  registerSession,
  reviewSession,
  settleSession,
} from '../services/settlement.service';
import { logger } from '../utils/logger';

const registerSchema = z.object({
  developerWallet: z.string().min(32),
  projectId: z.string().min(1),
  issueId: z.number().int().positive(),
  /** Deliverable pay — payable even with zero AI logs. */
  workBudgetUsdc: z.number().nonnegative().optional(),
  /** USDC per 1_000 tokens when metering recorded usage. */
  tokenRateUsdcPer1k: z.number().nonnegative().optional(),
  /** Escrow cap for the token component. */
  tokenBudgetUsdc: z.number().nonnegative().optional(),
  /** true = settle without encrypted logs (work-only / metering off). */
  allowEmptyLogs: z.boolean().optional(),
});

const logSchema = z.object({
  sessionId: z.string().startsWith('sess_'),
  encryptedPrompt: z.string().min(1),
  tokenCount: z.object({
    promptTokens: z.number().int().nonnegative(),
    completionTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().positive(),
  }),
  timestamp: z.string().datetime(),
});

const settleSchema = z.object({
  sessionId: z.string().startsWith('sess_'),
});

const reviewSchema = z.object({
  sessionId: z.string().startsWith('sess_'),
  action: z.enum(['approve', 'reject']),
});

export const sessionRouter = Router();

sessionRouter.post(
  '/register',
  internalAuth,
  asyncHandler(async (req, res) => {
    const body = registerSchema.parse(req.body);
    const result = await registerSession(body);
    res.status(201).json(result);
  })
);

sessionRouter.post(
  '/log',
  asyncHandler(async (req, res) => {
    const body = logSchema.parse(req.body);
    try {
      const accumulatedTokens = await appendEncryptedLog(
        body.sessionId,
        body.encryptedPrompt,
        body.tokenCount,
        body.timestamp
      );
      // Ciphertext size only — the payload itself is never logged.
      logger.info('log.appended', {
        sessionId: body.sessionId,
        totalTokens: body.tokenCount.totalTokens,
        accumulatedTokens,
        ciphertextChars: body.encryptedPrompt.length,
      });
      res.json({ status: 'logged', accumulatedTokens });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to log session';
      if (message.includes('not found')) {
        throw new AppError(404, message);
      }
      if (message.includes('not active')) {
        throw new AppError(409, message);
      }
      throw error;
    }
  })
);

sessionRouter.post(
  '/settle',
  internalAuth,
  asyncHandler(async (req, res) => {
    const body = settleSchema.parse(req.body);
    const result = await settleSession(body.sessionId);
    res.json(result);
  })
);

sessionRouter.post(
  '/review',
  employerAuth,
  asyncHandler(async (req, res) => {
    const body = reviewSchema.parse(req.body);
    const result = await reviewSession(body.sessionId, body.action);
    res.json(result);
  })
);

// Status polling endpoint. Required in V2 (TEE) mode where settle returns
// 'processing' immediately; also handy for dashboards in V1.
sessionRouter.get(
  '/:sessionId',
  asyncHandler(async (req, res) => {
    const sessionId = z.string().startsWith('sess_').parse(req.params.sessionId);
    const session = await getSession(sessionId);
    if (!session) {
      throw new AppError(404, 'Session not found');
    }

    res.json({
      sessionId: session.sessionId,
      status: session.status,
      accumulatedTokens: session.accumulatedTokens,
      verificationScore: session.verificationScore,
      auditResult: session.auditResult,
      transactionHash: session.transactionHash,
      reason: session.reviewReason,
      // Employer-blind: never include prompts/ciphertext; only purge flag.
      promptsPurged: Boolean(session.promptsPurgedAt),
    });
  })
);
