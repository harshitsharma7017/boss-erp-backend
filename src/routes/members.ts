import { Router } from 'express';
import {
  myMembershipSchema,
  myPaymentsSchema,
  receiptSchema,
  memberDashboardSchema,
  memberPreferencesSchema,
  myLevelsSchema,
  updateMemberPreferencesSchema,
} from '../contract';
import type { AppContext } from '../context';
import { audit } from '../lib/audit';
import { requireAuth, requireRole } from '../middleware/auth';
import { User } from '../models/user';
import { memberDashboard } from '../services/dashboard';
import { writeLimit } from '../services/feed/write-limit';
import { receiptFor } from '../services/finance/payments';
import { myMembership, myPayments } from '../services/finance/self';
import { levelsFor } from '../services/xp/levels';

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

  // Own membership, payments and receipts (finance). Another member's receipt id is a 404.
  router.get('/me/membership', async (req, res) => {
    res.json(myMembershipSchema.parse(await myMembership(req.user!.id, clock())));
  });

  router.get('/me/payments', async (req, res) => {
    res.json(myPaymentsSchema.parse(await myPayments(req.user!.id)));
  });

  router.get('/me/payments/:id/receipt', async (req, res) => {
    res.json(receiptSchema.parse(await receiptFor(String(req.params.id), req.user!.id)));
  });

  // Points, level and the leaderboards (own XP; other members appear as ranks and first names only).
  router.get('/me/levels', async (req, res) => {
    res.json(myLevelsSchema.parse(await levelsFor(req.user!.id, clock())));
  });

  return router;
}
