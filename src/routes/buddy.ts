import { Router } from 'express';
import mongoose from 'mongoose';
import { buddyProfileInputSchema, BUDDY_CONSENT_VERSION } from '../contract';
import type { AppContext } from '../context';
import { buddyEligibility, womenOnlyAvailability } from '../domain/buddy';
import { todayIst } from '../domain/roster-rules';
import { containsContactInfo } from '../domain/safety/contact-filter';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { BuddyProfile } from '../models/buddy-profile';
import { User } from '../models/user';
import { removeFromBuddy } from '../services/buddy/cascade';
import { meDto, profileDto } from '../services/buddy/dto';

export function buddyRouter(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx.env), requireRole('member'));

  const loadSelf = async (id: string) => {
    const u = await User.findById(id, {
      gender: 1,
      dateOfBirth: 1,
      role: 1,
      status: 1,
      womenOnlyVerifiedAt: 1,
      buddyRestrictedAt: 1,
    });
    if (!u) throw HttpError.unauthorized();
    return u;
  };

  router.get('/me', async (req, res) => {
    const u = await loadSelf(req.user!.id);
    const profile = await BuddyProfile.findOne({ memberId: u._id });
    const elig = buddyEligibility(u, todayIst(ctx.clock()));
    res.json(
      meDto({
        eligibility: elig.ok ? { ok: true, reason: null } : elig,
        gender: u.gender ?? null,
        womenOnly: womenOnlyAvailability(u),
        profile: profile ? profileDto(profile) : null,
      }),
    );
  });

  router.put('/profile', async (req, res) => {
    const input = buddyProfileInputSchema.parse(req.body);
    const u = await loadSelf(req.user!.id);
    const elig = buddyEligibility(u, todayIst(ctx.clock()));
    if (!elig.ok) {
      throw new HttpError(403, 'Gym Buddy is not available for you', 'buddy_not_eligible', {
        reason: elig.reason,
      });
    }
    if (containsContactInfo(input.bio)) {
      throw new HttpError(400, 'Remove contact details from your bio', 'bio_contact_info');
    }
    if (input.gender && u.gender) {
      throw new HttpError(409, 'Gender is already recorded', 'gender_locked');
    }
    const gender = u.gender ?? input.gender;
    if (input.womenOnly) {
      const avail = womenOnlyAvailability({ gender, womenOnlyVerifiedAt: u.womenOnlyVerifiedAt });
      if (!avail.available) {
        throw new HttpError(409, 'Women-only is not available for you', 'women_only_unavailable', {
          reason: avail.reason,
        });
      }
    }

    const now = ctx.clock();
    let created = false;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        if (input.gender && !u.gender) {
          await User.updateOne({ _id: u._id }, { $set: { gender: input.gender } }, { session });
        }
        const existing = await BuddyProfile.findOne({ memberId: u._id }).session(session);
        created = !existing;
        const fields = {
          goal: input.goal,
          usualSlot: input.usualSlot,
          workoutType: input.workoutType,
          level: input.level,
          bio: input.bio,
          womenOnly: input.womenOnly,
        };
        if (existing) {
          existing.set(fields);
          await existing.save({ session });
        } else {
          await BuddyProfile.create(
            [
              {
                ...fields,
                memberId: u._id,
                optedIn: true,
                consentAt: now,
                consentVersion: BUDDY_CONSENT_VERSION,
              },
            ],
            { session },
          );
          await audit(
            {
              actorId: u.id,
              action: 'buddy.opt_in',
              entity: 'buddyProfile',
              entityId: u.id,
              after: { consentVersion: BUDDY_CONSENT_VERSION },
            },
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }
    const profile = (await BuddyProfile.findOne({ memberId: u._id }))!;
    res.status(created ? 201 : 200).json({ profile: profileDto(profile) });
  });

  router.delete('/profile', async (req, res) => {
    const id = req.user!.id;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const had = await BuddyProfile.exists({ memberId: id }).session(session);
        await removeFromBuddy(id, 'opt_out', session);
        if (had) {
          await audit(
            {
              actorId: id,
              action: 'buddy.opt_out',
              entity: 'buddyProfile',
              entityId: id,
              after: { memberId: id },
            },
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }
    res.status(204).end();
  });

  return router;
}
