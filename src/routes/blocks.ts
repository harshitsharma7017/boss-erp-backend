import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose, { isValidObjectId } from 'mongoose';
import { blockListSchema, blockRequestSchema } from '../contract';
import type { AppContext } from '../context';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { Block } from '../models/block';
import { User } from '../models/user';
import { blockAndSever } from '../services/buddy/blocks';

export const BLOCKS_PER_HOUR = 20;
const HOUR_MS = 3_600_000;

/** Member-only block list. Blocking is silent: the blocked member is never notified. */
export function blocksRouter(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx.env), requireRole('member'));
  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req) => req.method === 'GET',
      keyGenerator: (req) => req.user!.id,
      message: { error: { code: 'rate_limited', message: 'Too many requests, slow down' } },
    }),
  );

  router.post('/', async (req, res) => {
    const { userId } = blockRequestSchema.parse(req.body);
    const me = req.user!.id;
    if (userId === me) throw new HttpError(400, 'You cannot block yourself', 'block_self');
    const target = isValidObjectId(userId)
      ? await User.findOne({ _id: userId, role: 'member' }, { firstName: 1, role: 1 })
      : null;
    if (!target) throw new HttpError(404, 'Member not found', 'user_not_found');

    const now = ctx.clock();
    const recent = await Block.countDocuments({
      blockerId: me,
      createdAt: { $gt: new Date(now.getTime() - HOUR_MS) },
    });
    if (recent >= BLOCKS_PER_HOUR) {
      throw new HttpError(429, 'Too many blocks, try again later', 'rate_limited');
    }

    let created = false;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        created = await blockAndSever(me, target._id, session, now);
      });
    } finally {
      await session.endSession();
    }
    const block = await Block.findOne({ blockerId: me, blockedId: target._id });
    res.status(created ? 201 : 200).json({
      block: {
        user: { id: target.id, firstName: target.firstName, role: target.role },
        createdAt: block!.createdAt.toISOString(),
      },
    });
  });

  router.get('/', async (req, res) => {
    const blocks = await Block.find({ blockerId: req.user!.id }).sort({ createdAt: -1 }).lean();
    const users = await User.find(
      { _id: { $in: blocks.map((b) => b.blockedId) } },
      { firstName: 1, role: 1 },
    ).lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));
    res.json(
      blockListSchema.parse({
        blocks: blocks.flatMap((b) => {
          const u = byId.get(String(b.blockedId));
          return u
            ? [
                {
                  user: { id: String(u._id), firstName: u.firstName, role: u.role },
                  createdAt: b.createdAt.toISOString(),
                },
              ]
            : [];
        }),
      }),
    );
  });

  router.delete('/:userId', async (req, res) => {
    const me = req.user!.id;
    const userId = req.params.userId;
    const block = isValidObjectId(userId)
      ? await Block.findOneAndDelete({ blockerId: me, blockedId: userId })
      : null;
    if (!block) throw new HttpError(404, 'Block not found', 'block_not_found');
    await audit({ actorId: me, action: 'block.delete', entity: 'block', entityId: userId! });
    res.status(204).end();
  });

  return router;
}
