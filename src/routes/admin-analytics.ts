import { Router } from 'express';
import { financeReportSchema, rangeQuerySchema } from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { financeReport } from '../services/analytics/finance-report';

/** Owner only: the business reports. Mounted at /admin (guards are per route, the mount is shared). */
export function adminAnalyticsRouter(ctx: AppContext): Router {
  const router = Router();
  const owner = [requireAuth(ctx.env), requireRole('owner'), writeLimit(120)];

  router.get('/analytics/finance', ...owner, async (req, res) => {
    const query = rangeQuerySchema.parse(req.query);
    res.json(financeReportSchema.parse(await financeReport(query, ctx.clock())));
  });

  return router;
}
