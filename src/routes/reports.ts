import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose, { isValidObjectId } from 'mongoose';
import { createReportResponseSchema, createReportSchema } from '../contract';
import type { AppContext } from '../context';
import { containsContactInfo } from '../domain/safety/contact-filter';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { Report } from '../models/report';
import { User } from '../models/user';
import { blockAndSever } from '../services/buddy/blocks';

export const REPORTS_PER_HOUR = 5;
const HOUR_MS = 3_600_000;

/** Member-only reports about another member. Reporter and target identity never leave admin views. */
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
    if (input.targetId === me)
      throw new HttpError(400, 'You cannot report yourself', 'report_self');
    const target = isValidObjectId(input.targetId)
      ? await User.findOne({ _id: input.targetId, role: 'member' }, { _id: 1 })
      : null;
    if (!target) throw new HttpError(404, 'Member not found', 'user_not_found');
    if (input.note && containsContactInfo(input.note)) {
      throw new HttpError(400, 'Remove contact details from your note', 'note_contact_info');
    }

    const now = ctx.clock();
    const open = await Report.findOne({
      reporterId: me,
      targetType: 'member',
      targetId: input.targetId,
      status: 'open',
    });
    let reportId: string;
    let blocked = false;
    let created = false;
    if (open) {
      reportId = open.id;
      if (input.alsoBlock) blocked = await alsoBlock(me, input.targetId, now);
    } else {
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
                targetType: 'member',
                targetId: input.targetId,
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
          if (input.alsoBlock) {
            await blockAndSever(me, input.targetId, session, now);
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
