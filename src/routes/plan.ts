import { Router } from 'express';
import { myPlanSchema, planInputSchema } from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { deletePlan, getPlan, savePlan } from '../services/plans/plans';

/**
 * The member's template workout and diet plan. Member only, own data only (no member id in the path).
 * Template lookup: no AI call, so no consent or age gate; a minor gets no calorie figure. Not shared
 * with trainers (trainers have no diet access) and not audited. Mounted at /members/me/plan.
 */
export function planRouter({ env, clock }: AppContext): Router {
  const router = Router();
  router.use(requireAuth(env), requireRole('member'));
  const writes = writeLimit(30);

  router.get('/', async (req, res) => {
    res.json(myPlanSchema.parse({ plan: await getPlan(req.user!.id, clock()) }));
  });

  router.put('/', writes, async (req, res) => {
    const input = planInputSchema.parse(req.body);
    res.json(myPlanSchema.parse({ plan: await savePlan(req.user!.id, input, clock()) }));
  });

  router.delete('/', writes, async (req, res) => {
    await deletePlan(req.user!.id);
    res.status(204).end();
  });

  return router;
}
