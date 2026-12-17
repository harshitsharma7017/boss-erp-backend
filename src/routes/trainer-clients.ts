import { Router } from 'express';
import { trainerClientsSchema } from '../contract';
import type { AppContext } from '../context';
import { todayIst } from '../domain/roster-rules';
import { requireAuth, requireRole } from '../middleware/auth';
import { clientsOf } from '../services/finance/trainers';

/** A trainer's own client list: first names, plan, batch and dates; no money, phone or email. Mounted at /trainer. */
export function trainerClientsRouter({ env, clock }: AppContext): Router {
  const router = Router();
  router.get('/clients', requireAuth(env), requireRole('trainer'), async (req, res) => {
    res.json(trainerClientsSchema.parse(await clientsOf(req.user!.id, todayIst(clock()))));
  });
  return router;
}
