import { Router } from 'express';
import {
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
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { inquiryDto, inquiryListItem } from '../services/inquiries/dto';
import { enrollInquiry, linkInquiry } from '../services/inquiries/enroll';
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

/**
 * Owner and admin: front-desk inquiries (leads). Mounted at /admin.
 * The only place inquiry phone, email and DOB are ever returned.
 */
export function adminInquiriesRouter(ctx: AppContext): Router {
  const router = Router();
  router.use('/inquiries', requireAuth(ctx.env), requireRole('owner', 'admin'), writeLimit(120));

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
      await respond(await loseInquiry(String(req.params.id), req.user!.id, input, ctx.clock())),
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
    await deleteInquiry(String(req.params.id), req.user!.id);
    res.status(204).end();
  });

  return router;
}
