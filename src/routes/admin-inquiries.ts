import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer, { MulterError } from 'multer';
import {
  INQUIRY_IMPORT_MAX_BYTES,
  importQuerySchema,
  importResultSchema,
  addFollowUpSchema,
  createInquirySchema,
  inquiriesPageSchema,
  inquiriesQuerySchema,
  inquiryDueCountSchema,
  enrollResponseSchema,
  inquiryResponseSchema,
  linkInquirySchema,
  loseInquirySchema,
  updateInquirySchema,
} from '../contract';
import type { AppContext } from '../context';
import { todayIst } from '../domain/roster-rules';
import { HttpError } from '../lib/http-error';
import { leadSuppressionKey } from '../lib/lead-suppression';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { inquiryDto, inquiryListItem } from '../services/inquiries/dto';
import { enrollInquiry, linkInquiry } from '../services/inquiries/enroll';
import { importMetaLeads } from '../services/leads/import';
import { userListItem } from '../services/users/dto';
import {
  addFollowUp,
  createInquiry,
  deleteInquiry,
  dueCount,
  findInquiry,
  findMatch,
  loseInquiry,
  pageInquiries,
  updateInquiry,
} from '../services/inquiries/inquiries';

/** One CSV in memory, never on disk. A size or shape problem is a 400 that says nothing about the file. */
const csvUpload: RequestHandler = (req, res, next) => {
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: INQUIRY_IMPORT_MAX_BYTES, files: 1, fields: 2, parts: 4 },
  }).single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(
        new HttpError(400, 'The file is too large (1 MB at most)', 'csv_too_large', {
          limit: 'bytes',
          max: INQUIRY_IMPORT_MAX_BYTES,
        }),
      );
    }
    if (err instanceof MulterError) {
      return next(new HttpError(400, 'Invalid upload', 'validation_error'));
    }
    next(err);
  });
};

/**
 * Owner and admin: front-desk inquiries (leads). Mounted at /admin.
 * The only place inquiry phone, email and DOB are ever returned.
 */
export function adminInquiriesRouter(ctx: AppContext): Router {
  const router = Router();
  router.use('/inquiries', requireAuth(ctx.env), requireRole('owner', 'admin'), writeLimit(120));
  const suppressionKey = leadSuppressionKey(ctx.env.SCAN_QR_SECRET);

  // Ten real imports per staff member per hour (a dry run writes nothing and is not counted).
  const importLimit = rateLimit({
    windowMs: 3_600_000,
    limit: ctx.importsPerHour ?? 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req) => req.query.dryRun === '1' || req.query.dryRun === 'true',
    keyGenerator: (req) => req.user!.id,
    message: { error: { code: 'rate_limited', message: 'Too many imports, try again later' } },
  });

  type Row = Awaited<ReturnType<typeof findInquiry>>;
  const dto = async (row: Row) => inquiryDto(row, todayIst(ctx.clock()), await findMatch(row));
  const respond = async (row: Row) => inquiryResponseSchema.parse({ inquiry: await dto(row) });

  router.get('/inquiries', async (req, res) => {
    const { view, q, cursor } = inquiriesQuerySchema.parse(req.query);
    const now = ctx.clock();
    const page = await pageInquiries(view, q, cursor, now);
    const today = todayIst(now);
    res.json(
      inquiriesPageSchema.parse({
        inquiries: page.rows.map((r) => inquiryListItem(r, today)),
        nextCursor: page.nextCursor,
      }),
    );
  });

  // Before /inquiries/:id so "due-count" is not read as an id.
  router.get('/inquiries/due-count', async (_req, res) => {
    res.json(inquiryDueCountSchema.parse({ count: await dueCount(ctx.clock()) }));
  });

  // Meta Lead Ads CSV export (multipart `file`). Before /inquiries/:id/... so "import" is not an id.
  router.post('/inquiries/import', importLimit, csvUpload, async (req, res) => {
    const { dryRun } = importQuerySchema.parse(req.query);
    if (!req.file) throw new HttpError(400, 'Choose a CSV file to import', 'missing_file');
    res.json(
      importResultSchema.parse(
        await importMetaLeads(req.user!, req.file.buffer, dryRun, ctx.clock(), suppressionKey),
      ),
    );
  });

  router.post('/inquiries', async (req, res) => {
    const input = createInquirySchema.parse(req.body);
    const { row, created } = await createInquiry(req.user!.id, input, ctx.clock());
    res.status(created ? 201 : 200).json(await respond(row));
  });

  router.get('/inquiries/:id', async (req, res) => {
    res.json(await respond(await findInquiry(String(req.params.id))));
  });

  router.patch('/inquiries/:id', async (req, res) => {
    const input = updateInquirySchema.parse(req.body);
    res.json(
      await respond(await updateInquiry(String(req.params.id), req.user!.id, input, ctx.clock())),
    );
  });

  router.post('/inquiries/:id/follow-ups', async (req, res) => {
    const input = addFollowUpSchema.parse(req.body);
    const row = await addFollowUp(String(req.params.id), req.user!.id, input, ctx.clock());
    res.status(201).json(await respond(row));
  });

  router.post('/inquiries/:id/lose', async (req, res) => {
    const input = loseInquirySchema.parse(req.body);
    res.json(
      await respond(
        await loseInquiry(String(req.params.id), req.user!.id, input, ctx.clock(), suppressionKey),
      ),
    );
  });

  router.post('/inquiries/:id/enroll', async (req, res) => {
    const actor = req.user!;
    const { row, user, temporaryPassword } = await enrollInquiry(
      actor,
      String(req.params.id),
      req.body,
      ctx.clock(),
    );
    res.status(201).json(
      enrollResponseSchema.parse({
        inquiry: await dto(row),
        user: userListItem(user, actor),
        temporaryPassword,
      }),
    );
  });

  router.post('/inquiries/:id/link', async (req, res) => {
    const { userId } = linkInquirySchema.parse(req.body);
    const row = await linkInquiry(req.user!, String(req.params.id), userId, ctx.clock());
    res.json(await respond(row));
  });

  router.delete('/inquiries/:id', requireRole('owner'), async (req, res) => {
    await deleteInquiry(String(req.params.id), req.user!.id, ctx.clock(), suppressionKey);
    res.status(204).end();
  });

  return router;
}
