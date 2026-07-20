import { Router } from 'express';
import { asyncHandler } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { listPaymentsForUser } from '../services/payment.service';

export const paymentsRouter = Router();
paymentsRouter.use(requireAuth);

paymentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const payments = await listPaymentsForUser(req.auth!.userId);
    res.json(
      payments.map((p) => ({
        paymentId: p.paymentId,
        jobId: p.jobId,
        type: p.type,
        amountUsdc: p.amountUsdc,
        status: p.status,
        solanaSignature: p.solanaSignature,
        createdAt: p.createdAt.toDate().toISOString(),
      }))
    );
  })
);
