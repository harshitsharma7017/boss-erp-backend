import { Router, type RequestHandler } from 'express';
import { feedMeSchema, feedPageSchema, feedQuerySchema, postResponseSchema } from '../contract';
import type { AppContext } from '../context';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { loadChannels, postDtos } from '../services/feed/dto';
import { feedEligibilityFor, requireFeedEligible } from '../services/feed/eligible';
import { loadFeedPage, loadVisiblePost } from '../services/feed/posts';

/** Community routers. Every route is member-only; all but /feed/me also need feed eligibility. */
export function feedRouters(ctx: AppContext, _writes: RequestHandler) {
  const base = ctx.env.mediaPublicBase;
  const guard = [requireAuth(ctx.env), requireRole('member')] as const;
  const eligible = requireFeedEligible(ctx);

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
  posts.get('/:id', async (req, res) => {
    const row = await loadVisiblePost(req.user!.id, String(req.params.id));
    const [post] = row ? await postDtos([row], req.user!.id, base) : [];
    if (!post) throw new HttpError(404, 'Post not found', 'post_not_found');
    res.json(postResponseSchema.parse({ post }));
  });

  return { feed, posts };
}
