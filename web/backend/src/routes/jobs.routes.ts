import { Router } from 'express';
import { existsSync, mkdirSync } from 'fs';
import multer from 'multer';
import { randomBytes } from 'crypto';
import path from 'path';
import { z } from 'zod';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { requireAuth, requireRole } from '../middleware/auth';
import {
  acceptJob,
  cancelJob,
  createJob,
  getJob,
  listJobs,
  listSubmissions,
  openJob,
  reconcileVerification,
  reviewJob,
  startJob,
  startVerification,
  submitJob,
} from '../services/job.service';
import {
  checkEscrowDeposit,
  createEscrowDeposit,
  getPayment,
  markEscrowConfirmed,
} from '../services/payment.service';
import { usageStore } from '../services/usage.store';
import { jobsCol } from '../services/firestore';
import { config } from '../config';
import { JobDocument, JobStatus } from '../types/web.types';

const createSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().min(1).max(5000),
  /** Preferred: deliverable budget. Falls back to budgetUsdc for older clients. */
  workBudgetUsdc: z.coerce.number().positive().max(1_000_000).optional(),
  budgetUsdc: z.coerce.number().positive().max(1_000_000).optional(),
  tokenRateUsdcPer1k: z.coerce.number().nonnegative().max(1_000).optional().default(0),
  tokenBudgetUsdc: z.coerce.number().nonnegative().max(1_000_000).optional().default(0),
  /** If true, developer must use basic/deep; maps to core allowEmptyLogs=false. */
  requireMetering: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
  techStack: z
    .union([z.array(z.string()), z.string()])
    .optional()
    .transform((v) => {
      if (!v) return [];
      if (Array.isArray(v)) return v;
      try {
        const parsed = JSON.parse(v);
        return Array.isArray(parsed) ? parsed.map(String) : String(v).split(',');
      } catch {
        return String(v)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }),
  referenceLinks: z
    .union([z.array(z.string()), z.string()])
    .optional()
    .transform((v) => {
      if (!v) return [];
      if (Array.isArray(v)) return v;
      try {
        const parsed = JSON.parse(v);
        return Array.isArray(parsed) ? parsed.map(String) : [String(v)];
      } catch {
        return String(v)
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }),
});

const listSchema = z.object({
  status: z
    .enum([
      'draft',
      'open',
      'assigned',
      'working',
      'submitted',
      'verifying',
      'pending_review',
      'completed',
      'rejected',
      'cancelled',
    ])
    .optional(),
  mine: z.enum(['true', 'false']).optional(),
  q: z.string().max(120).optional(),
  tech: z.string().max(200).optional(),
});

const submitSchema = z.object({
  gitUrl: z.string().url().max(500).optional().or(z.literal('')),
  githubRepo: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "Expected 'owner/repo'")
    .optional()
    .or(z.literal('')),
  issueId: z.coerce.number().int().positive().optional(),
  note: z.string().max(2000).optional(),
});

const startSchema = z.object({
  githubRepo: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .optional(),
  issueId: z.number().int().positive().optional(),
});

const reviewSchema = z.object({ action: z.enum(['approve', 'reject']) });

if (!existsSync(config.uploadsDir)) {
  mkdirSync(config.uploadsDir, { recursive: true });
}
const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadsDir,
    filename: (_req, file, cb) => {
      // Server-generated object keys; original names live in Firestore only.
      cb(null, `${Date.now()}-${randomBytes(6).toString('hex')}${path.extname(file.originalname).slice(0, 10)}`);
    },
  }),
  limits: { fileSize: config.maxUploadBytes, files: 5 },
});

function toJobResponse(job: JobDocument) {
  const { rsaPublicKeyPem: _omit, ...rest } = job;
  const workBudgetUsdc =
    typeof job.workBudgetUsdc === 'number' ? job.workBudgetUsdc : job.budgetUsdc;
  const tokenBudgetUsdc =
    typeof job.tokenBudgetUsdc === 'number' ? job.tokenBudgetUsdc : 0;
  const tokenRateUsdcPer1k =
    typeof job.tokenRateUsdcPer1k === 'number' ? job.tokenRateUsdcPer1k : 0;
  return {
    ...rest,
    workBudgetUsdc,
    tokenBudgetUsdc,
    tokenRateUsdcPer1k,
    budgetUsdc: job.budgetUsdc ?? workBudgetUsdc + tokenBudgetUsdc,
    requireMetering: Boolean(job.requireMetering),
    techStack: job.techStack ?? [],
    referenceLinks: job.referenceLinks ?? [],
    employerAttachments: job.employerAttachments ?? [],
    createdAt: job.createdAt.toDate().toISOString(),
    updatedAt: job.updatedAt.toDate().toISOString(),
    workStartedAt: job.workStartedAt ? job.workStartedAt.toDate().toISOString() : undefined,
    lastUsageSync: job.lastUsageSync
      ? {
          totalTokens: job.lastUsageSync.totalTokens,
          syncedAt: job.lastUsageSync.syncedAt.toDate().toISOString(),
        }
      : undefined,
  };
}

export const jobsRouter = Router();
jobsRouter.use(requireAuth);

jobsRouter.post(
  '/',
  requireRole('employer'),
  upload.array('attachments', 5),
  asyncHandler(async (req, res) => {
    const body = createSchema.parse(req.body);
    const workBudgetUsdc = body.workBudgetUsdc ?? body.budgetUsdc;
    if (workBudgetUsdc === undefined) {
      throw new AppError(400, 'workBudgetUsdc (or budgetUsdc) is required');
    }
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const job = await createJob(req.auth!.userId, {
      title: body.title,
      description: body.description,
      workBudgetUsdc,
      tokenRateUsdcPer1k: body.tokenRateUsdcPer1k,
      tokenBudgetUsdc: body.tokenBudgetUsdc,
      requireMetering: body.requireMetering,
      techStack: body.techStack,
      referenceLinks: body.referenceLinks,
      employerAttachments: files.map((f) => ({
        storagePath: f.filename,
        fileName: f.originalname,
        size: f.size,
      })),
    });
    res.status(201).json(toJobResponse(job));
  })
);

jobsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = listSchema.parse(req.query);
    const { userId, role } = req.auth!;
    const tech = query.tech
      ? query.tech
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    let jobs: JobDocument[];
    if (query.mine === 'true') {
      jobs =
        role === 'employer'
          ? await listJobs({
              employerId: userId,
              status: query.status,
              q: query.q,
              tech,
            })
          : await listJobs({
              developerId: userId,
              status: query.status,
              q: query.q,
              tech,
            });
    } else {
      jobs = await listJobs({
        status: (query.status as JobStatus) ?? 'open',
        q: query.q,
        tech,
      });
    }
    res.json(jobs.map(toJobResponse));
  })
);

jobsRouter.get(
  '/:jobId',
  asyncHandler(async (req, res) => {
    let job = await getJob(req.params.jobId);
    job = await reconcileVerification(job);

    const isParticipant =
      job.employerId === req.auth!.userId || job.assignedDeveloperId === req.auth!.userId;

    const submissions = isParticipant ? await listSubmissions(job.jobId) : [];
    res.json({
      ...toJobResponse(job),
      submissions: submissions.map((s) => ({
        submissionId: s.submissionId,
        gitUrl: s.gitUrl,
        note: s.note,
        attachments: s.attachments.map((a) => ({ fileName: a.fileName, size: a.size })),
        submittedAt: s.submittedAt.toDate().toISOString(),
      })),
    });
  })
);

// Live token usage (Redis / in-memory). Participants only.
jobsRouter.get(
  '/:jobId/usage',
  asyncHandler(async (req, res) => {
    const job = await getJob(req.params.jobId);
    if (job.employerId !== req.auth!.userId && job.assignedDeveloperId !== req.auth!.userId) {
      throw new AppError(403, 'Not a participant of this job');
    }
    const snap = await usageStore.get(job.jobId);
    const fallback = job.lastUsageSync
      ? {
          totalTokens: job.lastUsageSync.totalTokens,
          syncedAt: job.lastUsageSync.syncedAt.toMillis(),
        }
      : null;
    const usage = snap ?? fallback;
    res.json({
      jobId: job.jobId,
      totalTokens: usage?.totalTokens ?? 0,
      syncedAt: usage ? new Date(usage.syncedAt).toISOString() : null,
      syncLost: usage ? Date.now() - usage.syncedAt > 10 * 60_000 : false,
    });
  })
);

// --- Escrow (employer) ---

jobsRouter.post(
  '/:jobId/escrow',
  requireRole('employer'),
  asyncHandler(async (req, res) => {
    const job = await getJob(req.params.jobId);
    if (job.employerId !== req.auth!.userId) {
      throw new AppError(403, 'Not the owner of this job');
    }
    if (job.status !== 'draft') {
      throw new AppError(409, `Escrow can only be created for draft jobs`);
    }

    // Reuse a pending escrow payment if one exists.
    if (job.escrowPaymentId) {
      const existing = await getPayment(job.escrowPaymentId);
      if (existing.status === 'pending') {
        res.json(existing);
        return;
      }
    }

    const payment = await createEscrowDeposit(job);
    await jobsCol.doc(job.jobId).update({ escrowPaymentId: payment.paymentId });
    res.status(201).json(payment);
  })
);

// Polled by the frontend while the Solana Pay QR is displayed.
jobsRouter.post(
  '/:jobId/escrow/check',
  requireRole('employer'),
  asyncHandler(async (req, res) => {
    const job = await getJob(req.params.jobId);
    if (!job.escrowPaymentId) {
      throw new AppError(404, 'No escrow payment for this job');
    }
    let payment = await getPayment(job.escrowPaymentId);
    payment = await checkEscrowDeposit(payment);
    if (payment.status === 'confirmed' && job.status === 'draft') {
      await openJob(job.jobId);
    }
    res.json({ payment, jobStatus: (await getJob(job.jobId)).status });
  })
);

// Dev/demo only: confirm escrow without an on-chain transfer.
jobsRouter.post(
  '/:jobId/escrow/confirm-mock',
  requireRole('employer'),
  asyncHandler(async (req, res) => {
    if (!config.paymentsMock) {
      throw new AppError(403, 'Mock payments are disabled (set PAYMENTS_MOCK=true)');
    }
    const job = await getJob(req.params.jobId);
    if (!job.escrowPaymentId) {
      throw new AppError(404, 'No escrow payment for this job');
    }
    const payment = await markEscrowConfirmed(
      job.escrowPaymentId,
      `MOCK_${Date.now().toString(36)}`
    );
    if (job.status === 'draft') {
      await openJob(job.jobId);
    }
    res.json({ payment, jobStatus: (await getJob(job.jobId)).status });
  })
);

// --- Developer flow ---

jobsRouter.post(
  '/:jobId/accept',
  requireRole('developer'),
  asyncHandler(async (req, res) => {
    const job = await acceptJob(req.params.jobId, req.auth!.userId);
    res.json(toJobResponse(job));
  })
);

jobsRouter.post(
  '/:jobId/start',
  requireRole('developer'),
  asyncHandler(async (req, res) => {
    const body = startSchema.parse(req.body ?? {});
    const { job, deepLink } = await startJob(req.params.jobId, req.auth!.userId, body);
    res.json({ ...toJobResponse(job), deepLink });
  })
);

jobsRouter.post(
  '/:jobId/submit',
  requireRole('developer'),
  upload.array('attachments', 5),
  asyncHandler(async (req, res) => {
    const body = submitSchema.parse(req.body);
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const { job, submission } = await submitJob(req.params.jobId, req.auth!.userId, {
      gitUrl: body.gitUrl || undefined,
      githubRepo: body.githubRepo || undefined,
      issueId: body.issueId,
      note: body.note,
      attachments: files.map((f) => ({
        storagePath: f.filename,
        fileName: f.originalname,
        size: f.size,
      })),
    });

    // Submission immediately triggers verification (settle). V1 resolves
    // inline; V2 keeps the job in 'verifying' until the TEE reports back.
    const verified = await startVerification(job.jobId, req.auth!.userId);
    res.status(201).json({
      ...toJobResponse(verified),
      submissionId: submission.submissionId,
    });
  })
);

// Retry verification after a failed settle attempt (verifyError set).
jobsRouter.post(
  '/:jobId/verify',
  asyncHandler(async (req, res) => {
    const job = await startVerification(req.params.jobId, req.auth!.userId);
    res.json(toJobResponse(job));
  })
);

jobsRouter.post(
  '/:jobId/review',
  requireRole('employer'),
  asyncHandler(async (req, res) => {
    const body = reviewSchema.parse(req.body);
    const job = await reviewJob(req.params.jobId, req.auth!.userId, body.action);
    res.json(toJobResponse(job));
  })
);

jobsRouter.post(
  '/:jobId/cancel',
  requireRole('employer'),
  asyncHandler(async (req, res) => {
    const job = await cancelJob(req.params.jobId, req.auth!.userId);
    res.json(toJobResponse(job));
  })
);
