import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { createGymSchema, gymListSchema, gymResponseSchema, updateGymSchema } from '../contract';
import type { AppContext } from '../context';
import { audit } from '../lib/audit';
import { runInGym } from '../lib/gym-context';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { Gym } from '../models/gym';
import { gymDto } from '../services/gyms/gyms';
import { provisionGym } from '../services/gyms/provision';
import { copyCatalog } from '../services/gyms/copy-catalog';

const codeTaken = () => new HttpError(409, 'Another gym already uses that code', 'gym_code_taken');

/**
 * Gyms (branches), docs/multi-gym-plan.md, MG-01. Everyone may list (staff and members see only their
 * own gym); only the owner creates, edits and archives. A gym is never deleted.
 */
export function gymsRouter({ env }: AppContext): Router {
  const router = Router();
  router.use(requireAuth(env));

  router.get('/', async (req, res) => {
    const me = req.user!;
    const filter = me.role === 'owner' ? {} : { _id: me.gymId };
    const gyms = await Gym.find(filter).sort({ active: -1, createdAt: 1, _id: 1 }).lean();
    res.json(gymListSchema.parse({ gyms: gyms.map(gymDto) }));
  });

  router.post('/', requireRole('owner'), async (req, res) => {
    const { copyCatalogFrom, ...body } = createGymSchema.parse(req.body);
    if (copyCatalogFrom && !(await Gym.exists({ _id: copyCatalogFrom }))) {
      throw new HttpError(404, 'Unknown gym to copy from', 'gym_not_found');
    }
    let gym;
    try {
      gym = await Gym.create(body);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) throw codeTaken();
      throw err;
    }
    await provisionGym(gym.id as string); // roster settings, shift types, channels
    if (copyCatalogFrom) await copyCatalog(copyCatalogFrom, gym.id as string, req.user!.id);
    // The audit log is gym-wise: the new gym's own log records its creation.
    await runInGym(gym.id as string, () =>
      audit({
        actorId: req.user!.id,
        action: 'gym.create',
        entity: 'gym',
        entityId: gym.id as string,
        after: { code: gym.code },
      }),
    );
    res.status(201).json(gymResponseSchema.parse({ gym: gymDto(gym.toObject()) }));
  });

  router.patch('/:id', requireRole('owner'), async (req, res) => {
    const { id } = req.params as { id: string };
    if (!isValidObjectId(id)) throw HttpError.notFound();
    const patch = updateGymSchema.parse(req.body);
    const gym = await Gym.findById(id);
    if (!gym) throw HttpError.notFound();
    const before = { name: gym.name, city: gym.city, address: gym.address, active: gym.active };
    gym.set(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    await gym.save();
    const changed = Object.keys(patch).filter(
      (k) => before[k as keyof typeof before] !== gym.get(k),
    );
    if (changed.length) {
      await runInGym(id, () =>
        audit({
          actorId: req.user!.id,
          action: 'gym.update',
          entity: 'gym',
          entityId: id,
          // Field names and the active flag only: gym names and addresses are business data, kept out.
          after: { fields: changed, active: gym.active },
        }),
      );
    }
    res.json(gymResponseSchema.parse({ gym: gymDto(gym.toObject()) }));
  });

  return router;
}
