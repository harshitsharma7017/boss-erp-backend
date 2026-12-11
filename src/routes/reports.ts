import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose, { isValidObjectId } from 'mongoose';
import { createReportResponseSchema, createReportSchema } from '../contract';
import type { AppContext } from '../context';
import { containsContactInfo } from '../domain/safety/contact-filter';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { Media } from '../models/media';
import { Report } from '../models/report';
import { User } from '../models/user';
import { blockAndSever } from '../services/buddy/blocks';
import type { ReportedType } from '../services/feed/reported';
import { resolveReportTarget } from '../services/feed/report-target';

export const REPORTS_PER_HOUR = 5;
const HOUR_MS = 3_600_000;

/** Member-only reports about another member or about feed content (post, story, comment). Reporter and target identity never leave admin views. */
export function reportsRouter(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx.env), requireRole('member'));
  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => req.user!.id,
      message: { error: { code: 'rate_limited', message: 'Too many requests, slow down' } },
    }),
  );

  router.post('/', async (req, res) => {
    const input = createReportSchema.parse(req.body);
    const me = req.user!.id;
    const isMember = input.targetType === 'member';
    if (isMember && input.targetId === me)
      throw new HttpError(400, 'You cannot report yourself', 'report_self');
    if (!isMember && input.reason === 'fake_profile') {
      throw new HttpError(400, 'Invalid reason for content', 'validation_error');
    }
    if (!isMember && !isValidObjectId(input.targetId)) {
      throw new HttpError(404, 'Not found', `${input.targetType}_not_found`);
    }
    if (isMember) {
      const target = isValidObjectId(input.targetId)
        ? await User.findOne({ _id: input.targetId, role: 'member' }, { _id: 1 })
        : null;
      if (!target) throw new HttpError(404, 'Member not found', 'user_not_found');
    }
    if (input.note && containsContactInfo(input.note)) {
      throw new HttpError(400, 'Remove contact details from your note', 'note_contact_info');
    }

    const now = ctx.clock();
    const open = await Report.findOne({
      reporterId: me,
      targetType: input.targetType,
      targetId: input.targetId,
      status: 'open',
    });
    let reportId: string;
    let blocked = false;
    let created = false;
    if (open) {
      reportId = open.id;
      const authorId = isMember ? input.targetId : open.snapshot?.authorId;
      if (input.alsoBlock && authorId && (isMember || open.snapshot?.authorRole === 'member')) {
        blocked = await alsoBlock(me, String(authorId), now);
      }
    } else {
      // Content must be visible to the reporter, so it is checked after the replay case above
      // (reported content is hidden from the reporter at once).
      const content = isMember
        ? null
        : await resolveReportTarget(me, input.targetType as ReportedType, input.targetId, now);
      const recent = await Report.countDocuments({
        reporterId: me,
        createdAt: { $gt: new Date(now.getTime() - HOUR_MS) },
      });
      if (recent >= REPORTS_PER_HOUR) {
        throw new HttpError(429, 'Too many reports, try again later', 'rate_limited');
      }
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const [doc] = await Report.create(
            [
              {
                reporterId: me,
                targetType: input.targetType,
                targetId: input.targetId,
                snapshot: content && {
                  authorId: content.authorId,
                  authorRole: content.authorRole,
                  postId: content.postId,
                  text: content.text,
                  media: content.media,
                  contentCreatedAt: content.contentCreatedAt,
                  expiresAt: content.expiresAt,
                },
                reason: input.reason,
                note: input.note || null,
                context: input.context,
                createdAt: now,
              },
            ],
            { session },
          );
          reportId = doc!.id;
          created = true;
          await audit(
            { actorId: me, action: 'report.create', entity: 'report', entityId: reportId },
            { session },
          );
          if (content && (input.targetType === 'post' || input.targetType === 'story')) {
            // Files under a report are kept for the review, even for a story that expires.
            await Media.updateMany(
              { 'attachedTo.type': input.targetType, 'attachedTo.id': input.targetId },
              { $set: { evidenceHold: true } },
              { session },
            );
          }
          if (input.alsoBlock && (isMember || content?.authorRole === 'member')) {
            await blockAndSever(me, isMember ? input.targetId : content!.authorId, session, now);
            blocked = true;
          }
        });
      } finally {
        await session.endSession();
      }
    }
    res
      .status(created ? 201 : 200)
      .json(createReportResponseSchema.parse({ reportId: reportId!, blocked }));
  });

  async function alsoBlock(me: string, targetId: string, now: Date): Promise<boolean> {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await blockAndSever(me, targetId, session, now);
      });
    } finally {
      await session.endSession();
    }
    return true;
  }

  return router;
}
