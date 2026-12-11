import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  COMMENT_MAX,
  COMMENT_PAGE_SIZE,
  commentsPageSchema,
  createCommentResponseSchema,
  createCommentSchema,
} from '../contract';
import type { AppContext } from '../context';
import { validateText } from '../domain/feed/caption';
import { HttpError } from '../lib/http-error';
import { createComment, listComments, listReplies, removeComment } from '../services/feed/comments';

const pageQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(COMMENT_PAGE_SIZE).optional(),
});

/** `mergeParams` carries the parent router's :postId; Express types it loosely. */
const postIdOf = (req: Request) => String((req.params as Record<string, string>).postId);

const MESSAGES = {
  comment_empty: 'Comment cannot be empty',
  comment_too_long: 'Comment is too long',
  comment_contact_info: 'Comments cannot contain contact details',
} as const;

/** Mounted under /posts/:postId/comments. The caller adds auth, role and feed eligibility. */
export function commentsRouter(ctx: AppContext, writes: RequestHandler): Router {
  const router = Router({ mergeParams: true });

  router.get('/', async (req, res) => {
    const q = pageQuery.parse(req.query);
    res.json(commentsPageSchema.parse(await listComments(req.user!.id, postIdOf(req), q)));
  });

  router.get('/:commentId/replies', async (req, res) => {
    const q = pageQuery.parse(req.query);
    res.json(
      commentsPageSchema.parse(
        await listReplies(req.user!.id, postIdOf(req), String(req.params.commentId), q),
      ),
    );
  });

  router.post('/', writes, async (req, res) => {
    // Body problems get their own codes before the generic schema check.
    const raw = typeof req.body?.body === 'string' ? req.body.body : '';
    const text = validateText(raw, COMMENT_MAX, { allowEmpty: false, code: 'comment' });
    if (!text.ok) throw new HttpError(400, MESSAGES[text.code], text.code);
    const input = createCommentSchema.parse({ ...req.body, body: text.text });
    const result = await createComment(
      { id: req.user!.id, role: 'member' },
      postIdOf(req),
      input,
      ctx.clock(),
      ctx.notifier,
    );
    const { created, ...body } = result;
    res.status(created ? 201 : 200).json(createCommentResponseSchema.parse(body));
  });

  router.delete('/:commentId', writes, async (req, res) => {
    await removeComment(req.user!.id, postIdOf(req), String(req.params.commentId), ctx.clock());
    res.status(204).end();
  });

  return router;
}
