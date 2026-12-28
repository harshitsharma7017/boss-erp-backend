import { Router } from 'express';
import {
  financeReportSchema,
  leadsReportSchema,
  rangeQuerySchema,
  salesReportSchema,
} from '../contract';
import type { AppContext } from '../context';
import { allowAllGyms, requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { financeReport } from '../services/analytics/finance-report';
import { leadsReport } from '../services/analytics/leads';
import { salesReport } from '../services/analytics/sales';

/** Owner only: the business reports. Mounted at /admin (guards are per route, the mount is shared). */
export function adminAnalyticsRouter(ctx: AppContext): Router {
  const router = Router();
  // Reports add up across gyms, so the owner may ask for All gyms (docs/multi-gym-plan.md, MG-04).
  const owner = [requireAuth(ctx.env), requireRole('owner'), allowAllGyms(), writeLimit(120)];

  router.get('/analytics/finance', ...owner, async (req, res) => {
    const query = rangeQuerySchema.parse(req.query);
    res.json(financeReportSchema.parse(await financeReport(query, ctx.clock())));
  });

  router.get('/analytics/sales', ...owner, async (req, res) => {
    const query = rangeQuerySchema.parse(req.query);
    res.json(salesReportSchema.parse(await salesReport(query, ctx.clock())));
  });

  router.get('/analytics/leads', ...owner, async (req, res) => {
    const query = rangeQuerySchema.parse(req.query);
    res.json(leadsReportSchema.parse(await leadsReport(query, ctx.clock())));
  });

  return router;
}
