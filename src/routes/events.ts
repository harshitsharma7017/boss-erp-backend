import { Router } from 'express';
import { z } from 'zod';
import { eventResponseSchema, eventsPageSchema } from '../contract';
import type { AppContext } from '../context';
import { memberListFilter } from '../domain/events/rules';
import { requireAuth, requireRole } from '../middleware/auth';
import { eventDto, findEvent, pageEvents } from '../services/events/events';

/** Members: upcoming and cancelled-but-not-started events, and any event by id (old links keep working). */
export function eventsRouter({ env, clock }: AppContext): Router {
  const router = Router();
  const base = env.mediaPublicBase;
  router.use(requireAuth(env), requireRole('member'));

  router.get('/', async (req, res) => {
    const { cursor } = z.object({ cursor: z.string().optional() }).parse(req.query);
    const page = await pageEvents(memberListFilter(clock()), 1, cursor);
    res.json(
      eventsPageSchema.parse({
        events: page.rows.map((e) => eventDto(e, base)),
        nextCursor: page.nextCursor,
      }),
    );
  });

  router.get('/:id', async (req, res) => {
    const event = eventDto(await findEvent(String(req.params.id)), base);
    res.json(eventResponseSchema.parse({ event }));
  });

  return router;
}
