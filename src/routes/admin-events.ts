import { Router } from 'express';
import {
  adminEventResponseSchema,
  adminEventsPageSchema,
  adminEventsQuerySchema,
  cancelEventSchema,
  createEventSchema,
  updateEventSchema,
} from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import {
  adminEventDtos,
  cancelEvent,
  createEvent,
  findEvent,
  pageEvents,
  updateEvent,
} from '../services/events/events';

/** Owner and admin: create, edit and cancel gym events. Mounted at /admin. */
export function adminEventsRouter(ctx: AppContext): Router {
  const router = Router();
  const base = ctx.env.mediaPublicBase;
  router.use('/events', requireAuth(ctx.env), requireRole('owner', 'admin'), writeLimit(120));

  const one = async (row: Awaited<ReturnType<typeof findEvent>>) => {
    const [event] = await adminEventDtos([row], base);
    return adminEventResponseSchema.parse({ event });
  };

  router.get('/events', async (req, res) => {
    const { scope, cursor } = adminEventsQuerySchema.parse(req.query);
    const now = ctx.clock();
    const [filter, dir] =
      scope === 'upcoming'
        ? [{ status: 'scheduled', endsAt: { $gt: now } }, 1 as const]
        : scope === 'past'
          ? [{ status: 'scheduled', endsAt: { $lte: now } }, -1 as const]
          : [{ status: 'cancelled' }, -1 as const];
    const page = await pageEvents(filter, dir, cursor);
    res.json(
      adminEventsPageSchema.parse({
        events: await adminEventDtos(page.rows, base),
        nextCursor: page.nextCursor,
      }),
    );
  });

  router.get('/events/:id', async (req, res) => {
    res.json(await one(await findEvent(String(req.params.id))));
  });

  router.post('/events', async (req, res) => {
    const input = createEventSchema.parse(req.body);
    const { event, created } = await createEvent(req.user!.id, input, ctx.clock());
    res.status(created ? 201 : 200).json(await one(event));
  });

  router.patch('/events/:id', async (req, res) => {
    const input = updateEventSchema.parse(req.body);
    res.json(await one(await updateEvent(String(req.params.id), req.user!.id, input, ctx.clock())));
  });

  router.post('/events/:id/cancel', async (req, res) => {
    const { reason } = cancelEventSchema.parse(req.body ?? {});
    res.json(
      await one(await cancelEvent(String(req.params.id), req.user!.id, reason, ctx.clock())),
    );
  });

  return router;
}
