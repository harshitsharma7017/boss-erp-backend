import { Router } from 'express';
import {
  memberDashboardSchema,
  memberPreferencesSchema,
  updateMemberPreferencesSchema,
} from '../contract';
import type { AppContext } from '../context';
import { audit } from '../lib/audit';
import { requireAuth, requireRole } from '../middleware/auth';
import { User } from '../models/user';
import { memberDashboard } from '../services/dashboard';
import { writeLimit } from '../services/feed/write-limit';

/** The signed-in member's own settings and Home data. Mounted at /members. */
export function membersRouter({ env, clock }: AppContext): Router {
  const router = Router();
  router.use(requireAuth(env), requireRole('member'));

  router.get('/me/dashboard', async (req, res) => {
    const data = await memberDashboard(req.user!.id, clock(), env.mediaPublicBase);
    res.json(memberDashboardSchema.parse(data));
  });

  router.get('/me/preferences', async (req, res) => {
    const me = await User.findById(req.user!.id, { rankingOptOut: 1 }).lean();
    res.json(memberPreferencesSchema.parse({ rankingOptOut: !!me?.rankingOptOut }));
  });

  router.patch('/me/preferences', writeLimit(30), async (req, res) => {
    const { rankingOptOut } = updateMemberPreferencesSchema.parse(req.body);
    const before = await User.findByIdAndUpdate(req.user!.id, { rankingOptOut }).lean();
    if (!!before?.rankingOptOut !== rankingOptOut) {
      await audit({
        actorId: req.user!.id,
        action: 'member.ranking_preference',
        entity: 'user',
        entityId: req.user!.id,
        before: { rankingOptOut: !!before?.rankingOptOut },
        after: { rankingOptOut },
      });
    }
    res.json(memberPreferencesSchema.parse({ rankingOptOut }));
  });

  return router;
}
