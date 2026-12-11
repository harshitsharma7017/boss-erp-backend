import { Router } from 'express';
import mongoose, { isValidObjectId, type ClientSession } from 'mongoose';
import { adminReportsResponseSchema, reviewReportSchema, REPORT_STATUSES } from '../contract';
import type { AppContext } from '../context';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { BuddyProfile } from '../models/buddy-profile';
import { Report, type ReportDoc } from '../models/report';
import { User } from '../models/user';
import { removeFromBuddy } from '../services/buddy/cascade';

const PAGE = 50;
type ReportStatus = (typeof REPORT_STATUSES)[number];

/** Moderation queue and buddy restriction for owner and admin. Phone and email never appear here. */
export function adminSafetyRouter(ctx: AppContext): Router {
  const router = Router();
  const { clock, notifier } = ctx;
  router.use(requireAuth(ctx.env), requireRole('owner', 'admin'));

  const pub = (u: { _id: unknown; firstName: string; role: string }) => ({
    id: String(u._id),
    firstName: u.firstName,
    role: u.role,
  });

  async function dtos(docs: ReportDoc[]) {
    const userIds = new Set<string>();
    for (const r of docs) {
      userIds.add(String(r.reporterId));
      userIds.add(String(r.targetId));
      if (r.reviewedBy) userIds.add(String(r.reviewedBy));
    }
    const users = await User.find({ _id: { $in: [...userIds] } }, { firstName: 1, role: 1 }).lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));
    const profiles = await BuddyProfile.find({
      memberId: { $in: docs.map((r) => r.targetId) },
    }).lean();
    const profileOf = new Map(profiles.map((p) => [String(p.memberId), p]));
    const openCounts = await Report.aggregate<{ _id: unknown; n: number }>([
      {
        $match: {
          status: 'open',
          targetType: 'member',
          targetId: { $in: docs.map((r) => r.targetId) },
        },
      },
      { $group: { _id: '$targetId', n: { $sum: 1 } } },
    ]);
    const openOn = new Map(openCounts.map((c) => [String(c._id), c.n]));
    return docs.map((r) => {
      const target = byId.get(String(r.targetId));
      const reporter = byId.get(String(r.reporterId));
      const prof = profileOf.get(String(r.targetId));
      const reviewer = r.reviewedBy ? byId.get(String(r.reviewedBy)) : undefined;
      return {
        id: r.id,
        targetType: 'member' as const,
        target: target ? pub(target) : null,
        targetProfile: prof ? { usualSlot: prof.usualSlot, goal: prof.goal, bio: prof.bio } : null,
        reporter: reporter
          ? pub(reporter)
          : { id: String(r.reporterId), firstName: '', role: 'member' },
        reason: r.reason,
        note: r.note ?? null,
        context: r.context ?? null,
        status: r.status,
        action: r.action ?? null,
        actions: [],
        targetContent: null,
        createdAt: r.createdAt.toISOString(),
        reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
        reviewedBy: reviewer ? pub(reviewer) : null,
        reviewNote: r.reviewNote ?? null,
        openReportsOnTarget: openOn.get(String(r.targetId)) ?? 0,
      };
    });
  }

  router.get('/reports', async (req, res) => {
    const status = String(req.query.status ?? 'open') as ReportStatus;
    if (!REPORT_STATUSES.includes(status)) {
      throw new HttpError(400, 'Unknown status', 'validation');
    }
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : null;
    if (cursor && !isValidObjectId(cursor)) throw new HttpError(400, 'Bad cursor', 'validation');
    // Open reports go oldest first so nothing waits forever; reviewed ones newest first.
    const oldestFirst = status === 'open';
    const rows = await Report.find({
      targetType: 'member',
      status,
      ...(cursor ? { _id: oldestFirst ? { $gt: cursor } : { $lt: cursor } } : {}),
    })
      .sort({ _id: oldestFirst ? 1 : -1 })
      .limit(PAGE + 1);
    const page = rows.slice(0, PAGE);
    res.json(
      adminReportsResponseSchema.parse({
        reports: await dtos(page),
        nextCursor: rows.length > PAGE ? page[page.length - 1]!.id : null,
      }),
    );
  });

  router.get('/reports/open-count', async (_req, res) => {
    res.json({ count: await Report.countDocuments({ targetType: 'member', status: 'open' }) });
  });

  async function loadOpen(id: string | undefined) {
    const report =
      id && isValidObjectId(id) ? await Report.findOne({ _id: id, targetType: 'member' }) : null;
    if (!report) throw new HttpError(404, 'Report not found', 'report_not_found');
    if (report.status !== 'open') {
      throw new HttpError(409, 'Report is already reviewed', 'report_not_open');
    }
    return report;
  }

  async function restrictIn(
    memberId: string,
    actorId: string,
    session: ClientSession,
    now: Date,
    ids: string[],
  ) {
    await User.updateOne(
      { _id: memberId },
      { $set: { buddyRestrictedAt: now, buddyRestrictedBy: actorId } },
      { session },
    );
    ids.push(...(await removeFromBuddy(memberId, 'restricted', session, { now, notifier })));
    await audit(
      { actorId, action: 'buddy.restrict', entity: 'user', entityId: memberId },
      { session },
    );
  }

  async function review(
    req: { params: { id?: string }; body: unknown; user?: { id: string } },
    outcome: 'dismissed' | 'actioned',
  ) {
    const input = reviewReportSchema.parse(req.body ?? {});
    const report = await loadOpen(req.params.id);
    const actorId = req.user!.id;
    const now = clock();
    const restrict = outcome === 'actioned' && !!input.restrictBuddy;
    const ids: string[] = [];
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        ids.length = 0;
        const res = await Report.updateOne(
          { _id: report._id, status: 'open' },
          {
            $set: {
              status: outcome,
              action: outcome === 'actioned' ? (restrict ? 'buddy_restricted' : 'none') : null,
              reviewedBy: actorId,
              reviewedAt: now,
              reviewNote: input.note || null,
            },
          },
          { session },
        );
        if (res.modifiedCount !== 1) {
          throw new HttpError(409, 'Report is already reviewed', 'report_not_open');
        }
        await audit(
          {
            actorId,
            action: outcome === 'dismissed' ? 'report.dismiss' : 'report.action',
            entity: 'report',
            entityId: report.id,
            after: { note: input.note ?? null, restrictBuddy: restrict },
          },
          { session },
        );
        if (restrict) await restrictIn(String(report.targetId), actorId, session, now, ids);
      });
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(ids);
    return (await dtos([(await Report.findById(report._id))!]))[0]!;
  }

  router.post('/reports/:id/dismiss', async (req, res) => {
    res.json({ report: await review(req, 'dismissed') });
  });

  router.post('/reports/:id/action', async (req, res) => {
    res.json({ report: await review(req, 'actioned') });
  });

  async function loadMember(id: string | undefined) {
    const member = id && isValidObjectId(id) ? await User.findById(id) : null;
    if (!member) throw new HttpError(404, 'User not found', 'user_not_found');
    if (member.role !== 'member') throw new HttpError(400, 'Not a member', 'not_a_member');
    return member;
  }

  router.post('/buddy/:memberId/restrict', async (req, res) => {
    const member = await loadMember(req.params.memberId);
    const ids: string[] = [];
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        ids.length = 0;
        await restrictIn(member.id, req.user!.id, session, clock(), ids);
      });
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(ids);
    res.status(204).end();
  });

  router.post('/buddy/:memberId/unrestrict', async (req, res) => {
    const member = await loadMember(req.params.memberId);
    await User.updateOne(
      { _id: member._id },
      { $set: { buddyRestrictedAt: null, buddyRestrictedBy: null } },
    );
    await audit({
      actorId: req.user!.id,
      action: 'buddy.unrestrict',
      entity: 'user',
      entityId: member.id,
    });
    res.status(204).end();
  });

  return router;
}
