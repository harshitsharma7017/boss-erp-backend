import { Router } from 'express';
import mongoose, { isValidObjectId } from 'mongoose';
import {
  createUserSchema,
  updateMemberDetailsSchema,
  userListItemSchema,
  type Role,
} from '../contract';
import type { AppContext } from '../context';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { generateTemporaryPassword, hashPassword } from '../lib/password';
import { requireAuth, requireRole, type AuthUser } from '../middleware/auth';
import { buddyEligibility } from '../domain/buddy';
import { todayIst } from '../domain/roster-rules';
import { BuddyProfile } from '../models/buddy-profile';
import { User } from '../models/user';
import { removeFromBuddy } from '../services/buddy/cascade';

/** Which roles each staff role may create, reset, suspend or activate. Nobody manages an owner. */
const MANAGES: Partial<Record<Role, readonly Role[]>> = {
  owner: ['admin', 'trainer', 'member'],
  admin: ['trainer', 'member'],
};

const canManage = (actor: Role, target: Role) => !!MANAGES[actor]?.includes(target);

/** Phone goes only to owner/admin, and only for users they manage or themselves. */
function toListItem(
  u: InstanceType<typeof User>,
  actor?: { id: string; role: Role },
  optedIn = false,
) {
  const visible = !!actor && (u.id === actor.id || canManage(actor.role, u.role));
  return userListItemSchema.parse({
    id: u.id,
    firstName: u.firstName,
    email: u.email,
    phone: visible ? (u.phone ?? null) : null,
    role: u.role,
    status: u.status,
    mustChangePassword: u.mustChangePassword,
    createdAt: u.createdAt.toISOString(),
    memberDetails:
      actor && u.role === 'member' && canManage(actor.role, u.role)
        ? {
            gender: u.gender ?? null,
            dateOfBirth: u.dateOfBirth ? u.dateOfBirth.toISOString().slice(0, 10) : null,
            womenOnlyVerified: !!u.womenOnlyVerifiedAt,
            buddyRestricted: !!u.buddyRestrictedAt,
            buddyOptedIn: optedIn,
            feedRestrictedAt: u.feedRestrictedAt ? u.feedRestrictedAt.toISOString() : null,
          }
        : null,
  });
}

export function usersRouter(ctx: AppContext): Router {
  const { env } = ctx;
  const router = Router();
  router.use(requireAuth(env), requireRole('owner', 'admin'));

  async function loadManaged(actorRole: Role, id: string) {
    if (!isValidObjectId(id)) throw HttpError.notFound();
    const target = await User.findById(id).select('+phone');
    if (!target) throw HttpError.notFound();
    if (!canManage(actorRole, target.role)) throw HttpError.forbidden();
    return target;
  }

  router.get('/', async (req, res) => {
    const users = await User.find({}).select('+phone').sort({ createdAt: 1 });
    const opted = new Set(
      (await BuddyProfile.find({}, { memberId: 1 }).lean()).map((p) => p.memberId.toString()),
    );
    res.json({ users: users.map((u) => toListItem(u, req.user!, opted.has(u.id))) });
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
    res.status(201).json({ user: toListItem(user, actor), temporaryPassword });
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
    res.json({ user: toListItem(target, req.user!) });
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
    res.json({ user: toListItem(target, req.user!) });
  });

  async function loadManagedMember(actorRole: Role, id: string) {
    const target = await loadManaged(actorRole, id);
    if (target.role !== 'member') {
      throw new HttpError(400, 'Only members have member details', 'not_a_member');
    }
    return target;
  }

  const detailsResponse = async (target: InstanceType<typeof User>, actor: AuthUser) =>
    toListItem(target, actor, !!(await BuddyProfile.exists({ memberId: target._id })));

  router.patch('/:id/member-details', async (req, res) => {
    const actor = req.user!;
    const input = updateMemberDetailsSchema.parse(req.body);
    const target = await loadManagedMember(actor.role, req.params.id!);
    const notifyIds: string[] = [];
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        notifyIds.length = 0;
        const fresh = (await User.findById(target._id).session(session))!;
        if (input.gender !== undefined) fresh.gender = input.gender;
        if (input.dateOfBirth !== undefined) {
          fresh.dateOfBirth = new Date(`${input.dateOfBirth}T00:00:00Z`);
        }
        if (input.gender !== undefined && input.gender !== 'female') {
          fresh.womenOnlyVerifiedAt = null;
          fresh.womenOnlyVerifiedBy = null;
          await BuddyProfile.updateOne(
            { memberId: fresh._id },
            { $set: { womenOnly: false } },
            { session },
          );
        }
        await fresh.save({ session });
        if (!buddyEligibility(fresh, todayIst(ctx.clock())).ok) {
          notifyIds.push(
            ...(await removeFromBuddy(fresh.id, 'ineligible', session, {
              now: ctx.clock(),
              notifier: ctx.notifier,
            })),
          );
        }
        await audit(
          {
            actorId: actor.id,
            action: 'user.update_member_details',
            entity: 'user',
            entityId: fresh.id,
            after: {
              genderChanged: input.gender !== undefined,
              dateOfBirthChanged: input.dateOfBirth !== undefined,
            },
          },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    await ctx.notifier.dispatch(notifyIds);
    const fresh = (await User.findById(target._id).select('+phone'))!;
    res.json({ user: await detailsResponse(fresh, actor) });
  });

  router.post('/:id/women-only-verification', async (req, res) => {
    const actor = req.user!;
    const target = await loadManagedMember(actor.role, req.params.id!);
    if (target.gender !== 'female') {
      throw new HttpError(409, 'Only female members can be verified', 'gender_not_female');
    }
    target.womenOnlyVerifiedAt = new Date();
    target.womenOnlyVerifiedBy = new mongoose.Types.ObjectId(actor.id);
    await target.save();
    await audit({
      actorId: actor.id,
      action: 'user.verify_women_only',
      entity: 'user',
      entityId: target.id,
    });
    res.json({ user: await detailsResponse(target, actor) });
  });

  router.delete('/:id/women-only-verification', async (req, res) => {
    const actor = req.user!;
    const target = await loadManagedMember(actor.role, req.params.id!);
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await User.updateOne(
          { _id: target._id },
          { $set: { womenOnlyVerifiedAt: null, womenOnlyVerifiedBy: null } },
          { session },
        );
        await BuddyProfile.updateOne(
          { memberId: target._id },
          { $set: { womenOnly: false } },
          { session },
        );
        await audit(
          {
            actorId: actor.id,
            action: 'user.unverify_women_only',
            entity: 'user',
            entityId: target.id,
          },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    const fresh = (await User.findById(target._id).select('+phone'))!;
    res.json({ user: await detailsResponse(fresh, actor) });
  });

  return router;
}
