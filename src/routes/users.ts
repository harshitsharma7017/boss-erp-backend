import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { createUserSchema, userListItemSchema, type Role } from '../contract';
import type { Env } from '../config/env';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { generateTemporaryPassword, hashPassword } from '../lib/password';
import { requireAuth, requireRole } from '../middleware/auth';
import { User } from '../models/user';

/** Which roles each staff role may create, reset, suspend or activate. Nobody manages an owner. */
const MANAGES: Partial<Record<Role, readonly Role[]>> = {
  owner: ['admin', 'trainer', 'member'],
  admin: ['trainer', 'member'],
};

const canManage = (actor: Role, target: Role) => !!MANAGES[actor]?.includes(target);

function toListItem(u: InstanceType<typeof User>) {
  return userListItemSchema.parse({
    id: u.id,
    firstName: u.firstName,
    email: u.email,
    role: u.role,
    status: u.status,
    mustChangePassword: u.mustChangePassword,
    createdAt: u.createdAt.toISOString(),
  });
}

export function usersRouter(env: Env): Router {
  const router = Router();
  router.use(requireAuth(env), requireRole('owner', 'admin'));

  async function loadManaged(actorRole: Role, id: string) {
    if (!isValidObjectId(id)) throw HttpError.notFound();
    const target = await User.findById(id);
    if (!target) throw HttpError.notFound();
    if (!canManage(actorRole, target.role)) throw HttpError.forbidden();
    return target;
  }

  router.get('/', async (_req, res) => {
    const users = await User.find({}).sort({ createdAt: 1 });
    res.json({ users: users.map(toListItem) });
  });

  router.post('/', async (req, res) => {
    const actor = req.user!;
    const input = createUserSchema.parse(req.body);
    if (!canManage(actor.role, input.role)) throw HttpError.forbidden();

    const temporaryPassword = generateTemporaryPassword();
    let user;
    try {
      user = await User.create({
        ...input,
        passwordHash: await hashPassword(temporaryPassword),
        mustChangePassword: true,
      });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw HttpError.conflict('A user with that email or phone already exists');
      }
      throw err;
    }
    await audit({
      actorId: actor.id,
      action: 'user.create',
      entity: 'user',
      entityId: user.id,
      after: { email: user.email, role: user.role, firstName: user.firstName },
    });
    res.status(201).json({ user: toListItem(user), temporaryPassword });
  });

  router.post('/:id/reset-password', async (req, res) => {
    const target = await loadManaged(req.user!.role, req.params.id!);
    const temporaryPassword = generateTemporaryPassword();
    const before = { mustChangePassword: target.mustChangePassword };
    target.passwordHash = await hashPassword(temporaryPassword);
    target.mustChangePassword = true;
    target.tokenVersion += 1; // signs the user out everywhere
    await target.save();
    await audit({
      actorId: req.user!.id,
      action: 'user.reset_password',
      entity: 'user',
      entityId: target.id,
      before,
      after: { mustChangePassword: true },
    });
    res.json({ temporaryPassword });
  });

  router.post('/:id/suspend', async (req, res) => {
    const target = await loadManaged(req.user!.role, req.params.id!);
    const before = { status: target.status };
    target.status = 'suspended';
    target.tokenVersion += 1;
    await target.save();
    await audit({
      actorId: req.user!.id,
      action: 'user.suspend',
      entity: 'user',
      entityId: target.id,
      before,
      after: { status: 'suspended' },
    });
    res.json({ user: toListItem(target) });
  });

  router.post('/:id/activate', async (req, res) => {
    const target = await loadManaged(req.user!.role, req.params.id!);
    const before = { status: target.status };
    target.status = 'active';
    await target.save();
    await audit({
      actorId: req.user!.id,
      action: 'user.activate',
      entity: 'user',
      entityId: target.id,
      before,
      after: { status: 'active' },
    });
    res.json({ user: toListItem(target) });
  });

  return router;
}
