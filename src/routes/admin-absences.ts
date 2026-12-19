import { Router } from 'express';
import { absenceContactResponseSchema, absencesSchema, putAbsenceContactSchema } from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { absencesFor, setContacted } from '../services/absences';
import { writeLimit } from '../services/feed/write-limit';

/**
 * Members who have stopped coming (3 or more whole IST days) and those who came back. Owner and
 * admin. Names are first names only; there is no phone or email in any response. Mounted at /admin.
 */
export function adminAbsencesRouter(ctx: AppContext): Router {
  const router = Router();
  const staff = [requireAuth(ctx.env), requireRole('owner', 'admin'), writeLimit(120)];

  router.get('/absences', ...staff, async (_req, res) => {
    res.json(absencesSchema.parse(await absencesFor(ctx.clock())));
  });

  router.put('/absences/:memberId/contacted', ...staff, async (req, res) => {
    const { contacted } = putAbsenceContactSchema.parse(req.body);
    const row = await setContacted(
      req.user!.id,
      String(req.params.memberId),
      contacted,
      ctx.clock(),
    );
    res.json(absenceContactResponseSchema.parse({ row }));
  });

  return router;
}
