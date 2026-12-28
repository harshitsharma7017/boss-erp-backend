import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import express from 'express';
import multer, { MulterError } from 'multer';
import {
  MEDIA_KINDS,
  MEMBER_MEDIA_KINDS,
  uploadMediaResponseSchema,
  type MediaKind,
} from '../contract';
import { z } from 'zod';
import type { Env } from '../config/env';
import type { AppContext } from '../context';
import { UPLOADS_PER_HOUR } from '../domain/feed/constants';
import { MAX_UPLOAD_BYTES } from '../domain/media/policy';
import { HttpError } from '../lib/http-error';
import { SESSION_COOKIE, verifyMediaToken, verifySession } from '../lib/session';
import { requireAuth, requireRole } from '../middleware/auth';
import { Media } from '../models/media';
import { mediaDto } from '../services/feed/dto';
import { requireFeedEligible } from '../services/feed/eligible';
import { Limiter } from '../services/media/limiter';
import { processImage } from '../services/media/process-image';

const HOUR_MS = 3_600_000;

const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 4, parts: 6 },
}).single('file');

/** originalname and mimetype are never read: the type is decided from the bytes. */
export const parseUpload: RequestHandler = (req, res, next) => {
  parser(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(new HttpError(413, 'Photo is too large (8 MB at most)', 'file_too_large'));
    }
    if (err instanceof MulterError) {
      return next(new HttpError(400, 'Invalid upload', 'validation_error'));
    }
    next(err);
  });
};

export function mediaRouter(ctx: AppContext, writes: RequestHandler): Router {
  const router = Router();
  router.use(requireAuth(ctx.env), requireRole('member'), requireFeedEligible(ctx), writes);
  router.post('/upload', parseUpload, uploadHandler(ctx, MEMBER_MEDIA_KINDS));
  return router;
}

/** The upload step shared by member and staff routes; the caller adds auth, role and rate limits. */
export function uploadHandler(
  ctx: AppContext,
  kinds: readonly [MediaKind, ...MediaKind[]] = MEDIA_KINDS,
): RequestHandler {
  const limiter = new Limiter(2, 20_000);
  const uploadFields = z.object({ kind: z.enum(kinds), clientId: z.uuid() });
  return async (req, res) => {
    const me = req.user!.id;
    const { kind, clientId } = uploadFields.parse(req.body);
    const file = req.file;
    if (!file) throw new HttpError(400, 'Choose a photo to upload', 'missing_file');
    const now = ctx.clock();
    const reply = (status: number, doc: InstanceType<typeof Media>) =>
      res.status(status).json(
        uploadMediaResponseSchema.parse({
          media: { ...mediaDto(doc.id, doc as never, ctx.env.mediaPublicBase), kind: doc.kind },
        }),
      );

    const existing = await Media.findOne({ ownerId: me, clientId });
    if (existing && existing.status !== 'deleted') {
      if (existing.kind !== kind) throw new HttpError(409, 'clientId already used', 'conflict');
      return reply(200, existing);
    }
    const recent = await Media.countDocuments({
      ownerId: me,
      // Diet photos have their own daily limit and never use up the Community upload quota.
      kind: { $ne: 'meal' },
      createdAt: { $gt: new Date(now.getTime() - HOUR_MS) },
    });
    if (recent >= UPLOADS_PER_HOUR) {
      throw new HttpError(429, 'Too many uploads, try again later', 'rate_limited');
    }

    const processed = await limiter.run(() =>
      processImage(file.buffer, kind, ctx.store, now, ctx.logger),
    );
    try {
      const doc = await Media.create({
        ownerId: me,
        kind,
        status: 'pending',
        clientId,
        width: processed.width,
        height: processed.height,
        blurhash: processed.blurhash,
        variants: processed.variants,
        createdAt: now,
      });
      return reply(201, doc);
    } catch (e) {
      // A retry that raced us won: drop our files and return its row.
      const keys = new Set(Object.values(processed.variants).map((v) => v.key));
      await Promise.allSettled([...keys].map((k) => ctx.store.delete(k)));
      if ((e as { code?: number }).code === 11000) {
        const winner = await Media.findOne({ ownerId: me, clientId });
        if (winner) return reply(200, winner);
      }
      throw e;
    }
  };
}

/** Serves stored photos to any signed-in session. Checks the JWT only (no database read) to stay cheap per image. */
export function mediaFilesRouter(env: Pick<Env, 'JWT_SECRET'>, root: string): Router {
  const router = Router();
  // The web app's cookie, or the native apps' media token in ?mt= (an <img> cannot send a bearer).
  const requireMediaSession = async (req: Request, _res: Response, next: NextFunction) => {
    const token = req.cookies?.[SESSION_COOKIE];
    const mt = req.query.mt;
    const ok =
      typeof token === 'string'
        ? (await verifySession(env, token)) !== null
        : typeof mt === 'string' && mt.length <= 2000 && (await verifyMediaToken(env, mt));
    if (!ok) throw HttpError.unauthorized('Not authenticated');
    next();
  };
  router.use(
    requireMediaSession,
    express.static(root, {
      index: false,
      dotfiles: 'deny',
      redirect: false,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('Content-Disposition', 'inline');
      },
    }),
  );
  return router;
}
