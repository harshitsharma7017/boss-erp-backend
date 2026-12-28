import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { authSessionSchema } from '../contract';
import type { AppContext } from '../context';
import { HttpError } from '../lib/http-error';
import { audit } from '../lib/audit';
import { requireAuth } from '../middleware/auth';
import { Media } from '../models/media';
import { User } from '../models/user';
import { Limiter } from '../services/media/limiter';
import { processImage } from '../services/media/process-image';
import { avatarUrlFor } from '../services/profile/avatar';
import { gymRefFor } from '../services/gyms/gyms';
import { parseUpload } from './media';

/**
 * Own profile photo, for every role. Reuses the Community pipeline (type sniffing, EXIF stripping,
 * re-encode to WebP, local store), cropped square at 512 px. There is no user id in the path:
 * nobody can set another person's photo.
 */
export function avatarRouter(ctx: AppContext, writes: RequestHandler): Router {
  const router = Router();
  const limiter = new Limiter(2, 20_000);
  router.use(requireAuth(ctx.env), writes);

  const reply = async (userId: string, mediaId: string | null) => {
    const user = (await User.findById(userId).select('+phone'))!;
    const avatarUrl = await avatarUrlFor(mediaId, ctx.env.mediaPublicBase);
    return authSessionSchema.parse({
      user: {
        id: user.id,
        firstName: user.firstName,
        email: user.email,
        phone: user.phone ?? null,
        avatarUrl,
        role: user.role,
        gym: user.role === 'owner' ? null : await gymRefFor(user.gymId),
      },
      mustChangePassword: user.mustChangePassword,
    });
  };

  /** Drops the old photo's files and row. A failure only leaves an orphan for later, never blocks the user. */
  const dropMedia = async (mediaId: string | null) => {
    if (!mediaId) return;
    try {
      const old = await Media.findById(mediaId).lean();
      if (!old) return;
      const keys = new Set(Object.values(old.variants ?? {}).map((v) => v!.key));
      for (const key of keys) await ctx.store.delete(key);
      await Media.deleteOne({ _id: old._id });
    } catch (err) {
      ctx.logger.warn({ err }, 'could not remove the old profile photo');
    }
  };

  router.put('/', parseUpload, async (req, res) => {
    const me = req.user!.id;
    const file = req.file;
    if (!file) throw new HttpError(400, 'Choose a photo to upload', 'missing_file');
    const now = ctx.clock();
    const processed = await limiter.run(() =>
      processImage(file.buffer, 'avatar', ctx.store, now, ctx.logger),
    );
    const doc = await Media.create({
      ownerId: me,
      kind: 'avatar',
      status: 'attached',
      clientId: randomUUID(),
      width: processed.width,
      height: processed.height,
      blurhash: processed.blurhash,
      variants: processed.variants,
      createdAt: now,
    });
    const before = await User.findByIdAndUpdate(me, { avatarMediaId: doc._id });
    const previous = before?.avatarMediaId ? String(before.avatarMediaId) : null;
    await audit({
      actorId: me,
      action: 'user.update_avatar',
      entity: 'user',
      entityId: me,
      before: { hasAvatar: !!previous },
      after: { hasAvatar: true },
    });
    await dropMedia(previous);
    res.json(await reply(me, doc.id));
  });

  router.delete('/', async (req, res) => {
    const me = req.user!.id;
    const before = await User.findByIdAndUpdate(me, { avatarMediaId: null });
    const previous = before?.avatarMediaId ? String(before.avatarMediaId) : null;
    if (previous) {
      await audit({
        actorId: me,
        action: 'user.remove_avatar',
        entity: 'user',
        entityId: me,
        before: { hasAvatar: true },
        after: { hasAvatar: false },
      });
      await dropMedia(previous);
    }
    res.json(await reply(me, null));
  });

  return router;
}
