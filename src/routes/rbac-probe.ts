import { Router } from 'express';
import type { Env } from '../config/env';
import { requireAuth, requireRole } from '../middleware/auth';

/** Internal probe for RBAC tests (QA R-10). Only mounted when NODE_ENV=test. */
export function rbacProbeRouter(env: Env): Router {
  const router = Router();
  router.get('/owner-only', requireAuth(env), requireRole('owner'), (_req, res) => {
    res.json({ ok: true });
  });
  return router;
}
