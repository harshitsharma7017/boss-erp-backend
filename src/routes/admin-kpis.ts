import { Router } from 'express';
import { kpiTargetsSchema, kpisQuerySchema, kpisSchema, putKpiTargetsSchema } from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { getKpiTargets, kpisFor, putKpiTargets } from '../services/analytics/kpis';

/** Owner only: the dashboard KPIs against their monthly targets (task 17). Mounted at /admin. */
export function adminKpisRouter(ctx: AppContext): Router {
  const router = Router();
  const owner = [requireAuth(ctx.env), requireRole('owner'), writeLimit(120)];

  router.get('/analytics/kpis', ...owner, async (req, res) => {
    const { month } = kpisQuerySchema.parse(req.query);
    res.json(kpisSchema.parse(await kpisFor(month, ctx.clock())));
  });

  router.get('/kpi-targets', ...owner, async (req, res) => {
    const { month } = kpisQuerySchema.parse(req.query);
    res.json(kpiTargetsSchema.parse(await getKpiTargets(month, ctx.clock())));
  });

  router.put('/kpi-targets', ...owner, async (req, res) => {
    const input = putKpiTargetsSchema.parse(req.body);
    res.json(kpiTargetsSchema.parse(await putKpiTargets(req.user!, input, ctx.clock())));
  });

  return router;
}
