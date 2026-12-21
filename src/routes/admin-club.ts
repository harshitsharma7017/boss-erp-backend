import { Router } from 'express';
import { clubSettingsSchema, updateClubSettingsSchema } from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { loadClubSettings, updateClubSettings } from '../services/club-settings';
import { writeLimit } from '../services/feed/write-limit';

/** Club-wide switches (leaderboard names, trainer QR mode, member pass). Owner only. Mounted at /admin. */
export function adminClubRouter(ctx: AppContext): Router {
  const router = Router();
  const owner = [requireAuth(ctx.env), requireRole('owner'), writeLimit(30)];

  router.get('/club-settings', ...owner, async (_req, res) => {
    res.json(clubSettingsSchema.parse(await loadClubSettings()));
  });

  router.patch('/club-settings', ...owner, async (req, res) => {
    const patch = updateClubSettingsSchema.parse(req.body);
    res.json(clubSettingsSchema.parse(await updateClubSettings(req.user!.id, patch)));
  });

  return router;
}
