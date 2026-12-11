import { Router, type RequestHandler } from 'express';
import mongoose from 'mongoose';
import {
  POST_CAPTION_MAX,
  STORY_CAPTION_MAX,
  createPostSchema,
  createStorySchema,
  storiesResponseSchema,
  storiesSeenSchema,
  storyResponseSchema,
  feedMeSchema,
  feedPageSchema,
  feedQuerySchema,
  likeStateSchema,
  postResponseSchema,
  saveStateSchema,
  savedPageSchema,
} from '../contract';
import type { AppContext } from '../context';
import { validateCaption } from '../domain/feed/caption';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { Media } from '../models/media';
import { Post } from '../models/post';
import { setLike, setSaved } from '../services/feed/likes';
import { loadSavedPage } from '../services/feed/saved';
import { writeLimit } from '../services/feed/write-limit';
import { createStory, loadStories, markStoriesSeen } from '../services/feed/stories';
import { storyDto } from '../services/feed/dto';
import { Story } from '../models/story';
import { createPost } from '../services/feed/create-post';
import { loadChannels, postDtos } from '../services/feed/dto';
import { feedEligibilityFor, requireFeedEligible } from '../services/feed/eligible';
import { loadFeedPage, loadVisiblePost } from '../services/feed/posts';
import { deleteCommentNotifications } from '../services/feed/comments';
import { commentsRouter } from './comments';

/** Community routers. Every route is member-only; all but /feed/me also need feed eligibility. */
export function feedRouters(ctx: AppContext, writes: RequestHandler) {
  const base = ctx.env.mediaPublicBase;
  const guard = [requireAuth(ctx.env), requireRole('member')] as const;
  const eligible = requireFeedEligible(ctx);
  const commentWrites = writeLimit(30); // comment writes have their own per-minute limit
  const likeSave = writeLimit(120); // likes and saves have their own, higher limit

  const feed = Router();
  feed.use(...guard);
  feed.get('/me', async (req, res) => {
    const [result, channels] = await Promise.all([
      feedEligibilityFor(req.user!.id, ctx.clock()),
      loadChannels(),
    ]);
    res.json(
      feedMeSchema.parse({
        eligibility: result.ok ? { ok: true, reason: null } : { ok: false, reason: result.reason },
        channels: result.ok ? channels.list : [],
      }),
    );
  });
  feed.get('/', eligible, async (req, res) => {
    const q = feedQuerySchema.parse(req.query);
    res.json(feedPageSchema.parse(await loadFeedPage(req.user!.id, q, base)));
  });

  const posts = Router();
  posts.use(...guard, eligible);
  posts.post('/', writes, async (req, res) => {
    // Caption problems get their own codes before the generic schema check.
    const raw = typeof req.body?.caption === 'string' ? req.body.caption : '';
    const caption = validateCaption(raw, POST_CAPTION_MAX);
    if (!caption.ok) {
      throw new HttpError(
        400,
        caption.code === 'caption_too_long'
          ? 'Caption is too long'
          : 'Captions cannot contain contact details',
        caption.code,
      );
    }
    const input = createPostSchema.parse({ ...req.body, caption: caption.text });
    const me = req.user!;
    const { post: row, created } = await createPost(
      { id: me.id, role: 'member' },
      input,
      ctx.clock(),
    );
    const [post] = await postDtos([row.toObject()], me.id, base);
    res.status(created ? 201 : 200).json(postResponseSchema.parse({ post }));
  });

  posts.use('/:postId/comments', commentsRouter(ctx, commentWrites));

  posts.delete('/:id', writes, async (req, res) => {
    const id = String(req.params.id);
    const me = req.user!.id;
    const own = /^[0-9a-f]{24}$/i.test(id) ? await Post.findOne({ _id: id, authorId: me }) : null;
    if (!own) throw new HttpError(404, 'Post not found', 'post_not_found');
    if (own.status === 'removed') {
      res.status(204).end();
      return;
    }
    const now = ctx.clock();
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await Post.updateOne(
          { _id: id },
          { status: 'removed', removedAt: now, updatedAt: now },
          { session },
        );
        await Media.updateMany({ 'attachedTo.id': id }, { status: 'deleted' }, { session });
        await deleteCommentNotifications({ postId: id }, session);
        await audit(
          { actorId: me, action: 'post.remove_own', entity: 'post', entityId: id },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    res.status(204).end();
  });

  const visibleOr404 = async (userId: string, id: string) => {
    const row = await loadVisiblePost(userId, id);
    if (!row) throw new HttpError(404, 'Post not found', 'post_not_found');
    return String(row._id);
  };
  for (const want of [true, false]) {
    const method = want ? 'post' : 'delete';
    posts[method]('/:id/like', likeSave, async (req, res) => {
      const id = await visibleOr404(req.user!.id, String(req.params.id));
      res.json(likeStateSchema.parse(await setLike(req.user!.id, id, want, ctx.clock())));
    });
    posts[method]('/:id/save', likeSave, async (req, res) => {
      const id = await visibleOr404(req.user!.id, String(req.params.id));
      res.json(saveStateSchema.parse(await setSaved(req.user!.id, id, want, ctx.clock())));
    });
  }

  posts.get('/:id', async (req, res) => {
    const row = await loadVisiblePost(req.user!.id, String(req.params.id));
    const [post] = row ? await postDtos([row], req.user!.id, base) : [];
    if (!post) throw new HttpError(404, 'Post not found', 'post_not_found');
    res.json(postResponseSchema.parse({ post }));
  });

  const saved = Router();
  saved.use(...guard, eligible);
  saved.get('/', async (req, res) => {
    const q = feedQuerySchema.pick({ cursor: true, limit: true }).parse(req.query);
    res.json(
      savedPageSchema.parse(await loadSavedPage(req.user!.id, q.cursor, q.limit ?? 10, base)),
    );
  });

  const stories = Router();
  stories.use(...guard, eligible);
  stories.get('/', async (req, res) => {
    res.json(storiesResponseSchema.parse(await loadStories(req.user!.id, ctx.clock(), base)));
  });
  stories.post('/seen', likeSave, async (req, res) => {
    const { storyIds } = storiesSeenSchema.parse(req.body);
    await markStoriesSeen(req.user!.id, storyIds, ctx.clock());
    res.status(204).end();
  });
  stories.post('/', writes, async (req, res) => {
    const raw = typeof req.body?.caption === 'string' ? req.body.caption : '';
    const caption = validateCaption(raw, STORY_CAPTION_MAX);
    if (!caption.ok) {
      throw new HttpError(
        400,
        caption.code === 'caption_too_long'
          ? 'Caption is too long'
          : 'Captions cannot contain contact details',
        caption.code,
      );
    }
    const input = createStorySchema.parse({ ...req.body, caption: caption.text });
    const me = req.user!;
    const { story, created } = await createStory({ id: me.id, role: 'member' }, input, ctx.clock());
    res
      .status(created ? 201 : 200)
      .json(storyResponseSchema.parse({ story: storyDto(story.toObject(), me.id, base) }));
  });
  stories.delete('/:id', writes, async (req, res) => {
    const id = String(req.params.id);
    const me = req.user!.id;
    const own = /^[0-9a-f]{24}$/i.test(id) ? await Story.findOne({ _id: id, authorId: me }) : null;
    if (!own) throw new HttpError(404, 'Story not found', 'story_not_found');
    if (own.status !== 'removed') {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          await Story.updateOne({ _id: id }, { status: 'removed' }, { session });
          await Media.updateMany({ 'attachedTo.id': id }, { status: 'deleted' }, { session });
          await audit(
            { actorId: me, action: 'story.remove_own', entity: 'story', entityId: id },
            { session },
          );
        });
      } finally {
        await session.endSession();
      }
    }
    res.status(204).end();
  });

  return { feed, posts, saved, stories };
}
