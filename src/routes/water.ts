import { Router } from 'express';
import {
  isoDateSchema,
  myWaterQuerySchema,
  myWaterSchema,
  putWaterDaySchema,
  putWaterGoalSchema,
  waterDaySchema,
  waterGoalSchema,
} from '../contract';
import type { AppContext } from '../context';
import { todayIst } from '../domain/roster-rules/week';
import { waterEditAllowed } from '../domain/water/rules';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { myWater, putWaterDay, putWaterGoal } from '../services/water/water';

/**
 * The member's own water log. Member only; every query is by the signed-in member's id (there is no
 * member id in any path), so nobody else's data is reachable. Not shown to staff, not audited.
 * Mounted at /members/me/water.
 */
export function waterRouter({ env, clock }: AppContext): Router {
  const router = Router();
  router.use(requireAuth(env), requireRole('member'));
  const writes = writeLimit(60);

  router.get('/', async (req, res) => {
    const { days } = myWaterQuerySchema.parse(req.query);
    res.json(myWaterSchema.parse(await myWater(req.user!.id, clock(), days)));
  });

  router.put('/days/:date', writes, async (req, res) => {
    const { ml } = putWaterDaySchema.parse(req.body);
    const now = clock();
    const date = isoDateSchema.safeParse(req.params.date);
    if (!date.success || !waterEditAllowed(date.data, todayIst(now))) {
      throw new HttpError(
        400,
        'Water can be logged for today and the 6 days before',
        'date_invalid',
      );
    }
    res.json(waterDaySchema.parse(await putWaterDay(req.user!.id, date.data, ml, now)));
  });

  router.put('/goal', writes, async (req, res) => {
    const { goalMl } = putWaterGoalSchema.parse(req.body);
    res.json(waterGoalSchema.parse({ goalMl: await putWaterGoal(req.user!.id, goalMl) }));
  });

  return router;
}
