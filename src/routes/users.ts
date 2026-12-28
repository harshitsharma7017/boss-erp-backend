import { Router } from 'express';
import mongoose, { isValidObjectId } from 'mongoose';
import { createUserSchema, moveGymSchema, updateMemberDetailsSchema, type Role } from '../contract';
import type { AppContext } from '../context';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { generateTemporaryPassword, hashPassword } from '../lib/password';
import { canManage } from '../domain/users/manage';
import { requireAuth, requireRole, type AuthUser } from '../middleware/auth';
import { buddyEligibility } from '../domain/buddy';
import { todayIst } from '../domain/roster-rules';
import { BuddyProfile } from '../models/buddy-profile';
import { User } from '../models/user';
import { removeFromBuddy } from '../services/buddy/cascade';
import { createUserAccount, issueTemporaryPassword } from '../services/users/create-user';
import { userListItem } from '../services/users/dto';
import { moveUserToGym } from '../services/gyms/move';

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
    res.json({ users: users.map((u) => userListItem(u, req.user!, opted.has(u.id))) });
  });

  router.post('/', async (req, res) => {
    const actor = req.user!;
    const input = createUserSchema.parse(req.body);
    const { temporaryPassword, passwordHash } = await issueTemporaryPassword();
    const user = await createUserAccount(actor, input, passwordHash);
    res.status(201).json({ user: userListItem(user, actor), temporaryPassword });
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
    res.json({ user: userListItem(target, req.user!) });
  });

  // Owner only: move someone to another gym (docs/multi-gym-plan.md, MG-09).
  router.post('/:id/move-gym', requireRole('owner'), async (req, res) => {
    const { gymId } = moveGymSchema.parse(req.body);
    const id = String(req.params.id);
    if (!isValidObjectId(id)) throw HttpError.notFound();
    await moveUserToGym(req.user!.id, id, gymId, {
      now: ctx.clock(),
      notifier: ctx.notifier,
    });
    res.status(204).end();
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
    res.json({ user: userListItem(target, req.user!) });
  });

  async function loadManagedMember(actorRole: Role, id: string) {
    const target = await loadManaged(actorRole, id);
    if (target.role !== 'member') {
      throw new HttpError(400, 'Only members have member details', 'not_a_member');
    }
    return target;
  }

  const detailsResponse = async (target: InstanceType<typeof User>, actor: AuthUser) =>
    userListItem(target, actor, !!(await BuddyProfile.exists({ memberId: target._id })));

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
