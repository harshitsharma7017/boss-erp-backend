import { Router } from 'express';
import mongoose, { isValidObjectId, type ClientSession } from 'mongoose';
import { z } from 'zod';
import {
  COMMENT_PAGE_SIZE,
  REPORT_NOTE_MAX,
  adminPostSchema,
  adminPostsQuerySchema,
  adminPostsPageSchema,
  adminStorySchema,
  createChallengeStorySchema,
  createStaffPostSchema,
} from '../contract';
import type { AppContext } from '../context';
import type { ModerationOp } from '../domain/feed/moderation';
import { cursorFilter, decodeCursor, encodeCursor } from '../domain/feed/cursor';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { Comment } from '../models/comment';
import { Post } from '../models/post';
import { Report } from '../models/report';
import { Story } from '../models/story';
import { User } from '../models/user';
import { STAFF_POSTS_PER_HOUR } from '../domain/feed/constants';
import { checkedCaption, createPost } from '../services/feed/create-post';
import { createStory } from '../services/feed/stories';
import { parseUpload, uploadHandler } from './media';
import { writeLimit } from '../services/feed/write-limit';
import {
  adminCommentDtos,
  adminPostDtos,
  adminStoryDtos,
} from '../services/moderation/admin-views';
import { moderateContent, type ContentKind } from '../services/moderation/content';
import { releaseEvidence } from '../services/moderation/evidence';
import { restrictFeed, unrestrictFeed } from '../services/moderation/restrict';

const noteSchema = z.object({ note: z.string().trim().max(REPORT_NOTE_MAX).optional() });
const commentsQuery = z.object({
  parentId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(COMMENT_PAGE_SIZE).optional(),
});
const NOT_FOUND = {
  post: ['Post not found', 'post_not_found'],
  story: ['Story not found', 'story_not_found'],
  comment: ['Comment not found', 'comment_not_found'],
} as const;
const notFound = (kind: ContentKind) => new HttpError(404, NOT_FOUND[kind][0], NOT_FOUND[kind][1]);
const ACTION = { hide: 'content_hidden', delete: 'content_deleted' } as const;

/** Community for owner and admin: every status is visible, blocks do not apply, people are public fields only. */
export function adminCommunityRouter(ctx: AppContext): Router {
  const router = Router();
  const { clock, notifier } = ctx;
  const base = ctx.env.mediaPublicBase;
  router.use(requireAuth(ctx.env), requireRole('owner', 'admin'));
  router.use(writeLimit(120));

  const postRow = async (id: string) => {
    const row = isValidObjectId(id) ? await Post.findById(id).lean() : null;
    if (!row) throw notFound('post');
    return row;
  };

  router.get('/community/posts', async (req, res) => {
    const q = adminPostsQuerySchema.parse(req.query);
    const limit = q.limit ?? 20;
    const filter: Record<string, unknown> =
      q.status && q.status !== 'all' ? { status: q.status } : {};
    if (q.cursor !== undefined) {
      const c = decodeCursor(q.cursor);
      if (!c) throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
      Object.assign(filter, cursorFilter(c));
    }
    const rows = await Post.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json(
      adminPostsPageSchema.parse({
        posts: await adminPostDtos(page, req.user!.id, base),
        nextCursor:
          rows.length > limit && last
            ? encodeCursor({ createdAt: last.createdAt, id: String(last._id) })
            : null,
      }),
    );
  });

  async function postResponse(id: string, staffId: string) {
    const [post] = await adminPostDtos([await postRow(id)], staffId, base);
    if (!post) throw notFound('post');
    return { post };
  }

  router.get('/posts/:id', async (req, res) => {
    res.json(await postResponse(String(req.params.id), req.user!.id));
  });

  router.get('/posts/:id/comments', async (req, res) => {
    const q = commentsQuery.parse(req.query);
    const post = await postRow(String(req.params.id));
    const limit = q.limit ?? COMMENT_PAGE_SIZE;
    if (q.parentId !== undefined && !isValidObjectId(q.parentId)) throw notFound('comment');
    const filter: Record<string, unknown> = {
      postId: post._id,
      parentId: q.parentId ?? null,
    };
    if (q.cursor !== undefined) {
      const c = decodeCursor(q.cursor);
      if (!c) throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
      filter.$or = [
        { createdAt: { $gt: c.createdAt } },
        { createdAt: c.createdAt, _id: { $gt: c.id } },
      ];
    }
    const found = await Comment.find(filter)
      .sort({ createdAt: 1, _id: 1 })
      .limit(limit + 1)
      .lean();
    const rows = found.slice(0, limit);
    const last = rows[rows.length - 1];
    res.json({
      comments: await adminCommentDtos(rows),
      nextCursor:
        found.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt, id: String(last._id) })
          : null,
    });
  });

  router.get('/community/stories', async (_req, res) => {
    const now = clock();
    const open = await Report.distinct('targetId', { targetType: 'story', status: 'open' });
    const rows = await Story.find({ $or: [{ expiresAt: { $gt: now } }, { _id: { $in: open } }] })
      .sort({ pinned: -1, createdAt: -1, _id: -1 })
      .lean();
    res.json({ stories: await adminStoryDtos(rows, base) });
  });

  /** Hide, unhide or delete, settling the open reports about it for hide and delete. */
  async function moderate(
    kind: ContentKind,
    id: string,
    op: ModerationOp,
    actorId: string,
    note?: string,
  ) {
    if (!isValidObjectId(id)) throw notFound(kind);
    const now = clock();
    const notified: string[] = [];
    const session = await mongoose.startSession();
    try {
      let found = true;
      await session.withTransaction(async () => {
        notified.length = 0;
        const out = await moderateContent({ kind, id, op, actorId, now, notifier, session, note });
        found = out.outcome !== 'gone';
        notified.push(...out.notified);
        if (op !== 'unhide' && found)
          await settleReports(kind, id, op, actorId, now, note, session);
      });
      if (!found) throw notFound(kind);
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(notified);
  }

  async function settleReports(
    kind: ContentKind,
    id: string,
    op: 'hide' | 'delete',
    actorId: string,
    now: Date,
    note: string | undefined,
    session: ClientSession,
  ) {
    await Report.updateMany(
      { targetType: kind, targetId: id, status: 'open' },
      {
        $set: {
          status: 'actioned',
          action: ACTION[op],
          actions: [ACTION[op]],
          reviewedBy: actorId,
          reviewedAt: now,
          reviewNote: note || null,
        },
      },
      { session },
    );
    await releaseEvidence({ targetType: kind, targetId: id }, 'actioned', now, session);
  }

  for (const op of ['hide', 'unhide'] as const) {
    router.post(`/posts/:id/${op}`, async (req, res) => {
      const { note } = noteSchema.parse(req.body ?? {});
      await moderate('post', String(req.params.id), op, req.user!.id, note);
      res.json(await postResponse(String(req.params.id), req.user!.id));
    });
    router.post(`/comments/:id/${op}`, async (req, res) => {
      const { note } = noteSchema.parse(req.body ?? {});
      await moderate('comment', String(req.params.id), op, req.user!.id, note);
      res.json(await commentResponse(String(req.params.id)));
    });
  }
  router.delete('/posts/:id', async (req, res) => {
    const { note } = noteSchema.parse(req.body ?? {});
    await moderate('post', String(req.params.id), 'delete', req.user!.id, note);
    res.json(await postResponse(String(req.params.id), req.user!.id));
  });
  router.delete('/comments/:id', async (req, res) => {
    const { note } = noteSchema.parse(req.body ?? {});
    await moderate('comment', String(req.params.id), 'delete', req.user!.id, note);
    res.json(await commentResponse(String(req.params.id)));
  });
  router.post('/stories/:id/hide', async (req, res) => {
    const { note } = noteSchema.parse(req.body ?? {});
    await moderate('story', String(req.params.id), 'hide', req.user!.id, note);
    res.json(await storyResponse(String(req.params.id)));
  });
  router.delete('/stories/:id', async (req, res) => {
    const { note } = noteSchema.parse(req.body ?? {});
    await moderate('story', String(req.params.id), 'delete', req.user!.id, note);
    res.json(await storyResponse(String(req.params.id)));
  });

  async function commentResponse(id: string) {
    const row = await Comment.findById(id).lean();
    const [comment] = row ? await adminCommentDtos([row]) : [];
    if (!comment) throw notFound('comment');
    return { comment };
  }
  async function storyResponse(id: string) {
    const row = await Story.findById(id).lean();
    const [story] = row ? await adminStoryDtos([row], base) : [];
    if (!story) throw notFound('story');
    return { story };
  }

  // Staff authoring: the same image pipeline and limits as members, without the feed-eligibility gate.
  router.post('/media/upload', parseUpload, uploadHandler(ctx));

  router.post('/posts', async (req, res) => {
    const caption = checkedCaption(req.body?.caption);
    const input = createStaffPostSchema.parse({ ...req.body, caption });
    const me = req.user!;
    const { post: row, created } = await createPost(
      { id: me.id, role: me.role as 'owner' | 'admin' },
      input,
      clock(),
      { limitPerHour: STAFF_POSTS_PER_HOUR, auditAction: 'post.create_staff' },
    );
    const [post] = await adminPostDtos([row.toObject()], me.id, base);
    res.status(created ? 201 : 200).json(z.object({ post: adminPostSchema }).parse({ post }));
  });

  router.post('/stories/challenge', async (req, res) => {
    const input = createChallengeStorySchema.parse(req.body);
    const me = req.user!;
    const { story: row, created } = await createStory(
      { id: me.id, role: me.role as 'owner' | 'admin' },
      input,
      clock(),
      { challenge: true },
    );
    const [story] = await adminStoryDtos([row.toObject()], base);
    res.status(created ? 201 : 200).json(z.object({ story: adminStorySchema }).parse({ story }));
  });

  async function loadMember(id: string | undefined) {
    const member = id && isValidObjectId(id) ? await User.findById(id) : null;
    if (!member) throw new HttpError(404, 'User not found', 'user_not_found');
    if (member.role !== 'member') throw new HttpError(400, 'Not a member', 'not_a_member');
    return member;
  }

  router.post('/feed/:memberId/restrict', async (req, res) => {
    const member = await loadMember(req.params.memberId);
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() => restrictFeed(member.id, req.user!.id, clock(), session));
    } finally {
      await session.endSession();
    }
    res.status(204).end();
  });

  router.post('/feed/:memberId/unrestrict', async (req, res) => {
    const member = await loadMember(req.params.memberId);
    await unrestrictFeed(member.id, req.user!.id);
    res.status(204).end();
  });

  return router;
}
