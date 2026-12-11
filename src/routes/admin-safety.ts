import { Router } from 'express';
import mongoose, { isValidObjectId, type ClientSession } from 'mongoose';
import { adminReportsResponseSchema, reviewReportSchema, REPORT_STATUSES } from '../contract';
import type { AppContext } from '../context';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { reviewOutcome } from '../domain/feed/moderation';
import { Report } from '../models/report';
import { User } from '../models/user';
import { removeFromBuddy } from '../services/buddy/cascade';
import { reportDtos } from '../services/moderation/admin-dto';
import { moderateContent, type ContentKind } from '../services/moderation/content';
import { releaseEvidence } from '../services/moderation/evidence';
import { restrictFeed } from '../services/moderation/restrict';

const PAGE = 50;
type ReportStatus = (typeof REPORT_STATUSES)[number];

/** Moderation queue and buddy restriction for owner and admin. Phone and email never appear here. */
export function adminSafetyRouter(ctx: AppContext): Router {
  const router = Router();
  const { clock, notifier } = ctx;
  router.use(requireAuth(ctx.env), requireRole('owner', 'admin'));

  router.get('/reports', async (req, res) => {
    const status = String(req.query.status ?? 'open') as ReportStatus;
    if (!REPORT_STATUSES.includes(status)) {
      throw new HttpError(400, 'Unknown status', 'validation');
    }
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : null;
    if (cursor && !isValidObjectId(cursor)) throw new HttpError(400, 'Bad cursor', 'validation');
    // Open reports go oldest first so nothing waits forever; reviewed ones newest first.
    const oldestFirst = status === 'open';
    const type = String(req.query.type ?? 'all');
    if (!['all', 'member', 'content'].includes(type)) {
      throw new HttpError(400, 'Unknown type', 'validation');
    }
    const rows = await Report.find({
      ...(type === 'all' ? {} : { targetType: type === 'member' ? 'member' : { $ne: 'member' } }),
      status,
      ...(cursor ? { _id: oldestFirst ? { $gt: cursor } : { $lt: cursor } } : {}),
    })
      .sort({ _id: oldestFirst ? 1 : -1 })
      .limit(PAGE + 1);
    const page = rows.slice(0, PAGE);
    res.json(
      adminReportsResponseSchema.parse({
        reports: await reportDtos(page, clock(), ctx.env.mediaPublicBase),
        nextCursor: rows.length > PAGE ? page[page.length - 1]!.id : null,
      }),
    );
  });

  router.get('/reports/open-count', async (_req, res) => {
    res.json({ count: await Report.countDocuments({ status: 'open' }) });
  });

  async function loadOpen(id: string | undefined) {
    const report = id && isValidObjectId(id) ? await Report.findOne({ _id: id }) : null;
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
    const picked = reviewOutcome({
      outcome,
      targetType: report.targetType,
      contentAction: input.contentAction,
      restrictFeed: input.restrictFeed,
      restrictBuddy: input.restrictBuddy,
    });
    if (!picked.ok) throw new HttpError(400, 'Invalid review options', picked.code);
    const actions = picked.actions.filter((a) => a !== 'none');
    const actorId = req.user!.id;
    const now = clock();
    const targetId = String(report.targetId);
    const isMember = report.targetType === 'member';
    const authorId = isMember ? targetId : String(report.snapshot?.authorId ?? '');
    const ids: string[] = [];
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        ids.length = 0;
        const fields = {
          status: outcome,
          action: outcome === 'actioned' ? picked.summary : null,
          actions,
          reviewedBy: actorId,
          reviewedAt: now,
          reviewNote: input.note || null,
        };
        const res = await Report.updateOne(
          { _id: report._id, status: 'open' },
          { $set: fields },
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
            after: { note: input.note ?? null, actions },
          },
          { session },
        );
        if (outcome === 'actioned') {
          if (input.contentAction && !isMember) {
            const moved = await moderateContent({
              kind: report.targetType as ContentKind,
              id: targetId,
              op: input.contentAction,
              actorId,
              now,
              notifier,
              session,
              note: input.note,
            });
            ids.push(...moved.notified);
          }
          if (input.restrictFeed && authorId) await restrictFeed(authorId, actorId, now, session);
          if (input.restrictBuddy) await restrictIn(targetId, actorId, session, now, ids);
          // Acting on content or a member settles every other open report about it.
          await Report.updateMany(
            { targetType: report.targetType, targetId: report.targetId, status: 'open' },
            { $set: { ...fields, reviewNote: input.note || null } },
            { session },
          );
        }
        await releaseEvidence({ targetType: report.targetType, targetId }, outcome, now, session);
      });
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(ids);
    return (
      await reportDtos([(await Report.findById(report._id))!], clock(), ctx.env.mediaPublicBase)
    )[0]!;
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
