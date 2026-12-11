import type { Types } from 'mongoose';
import { buddyEligibility, buildExclusions, rankCandidates } from '../../domain/buddy';
import type { PoolMember, Ranked } from '../../domain/buddy';
import { todayIst } from '../../domain/roster-rules';
import { Block } from '../../models/block';
import { BuddyInvite } from '../../models/buddy-invite';
import { BuddyMatch } from '../../models/buddy-match';
import { BuddyProfile } from '../../models/buddy-profile';
import { BuddySkip } from '../../models/buddy-skip';
import { User } from '../../models/user';

type ProfileDoc = {
  memberId: Types.ObjectId;
  goal: PoolMember['profile']['goal'];
  usualSlot: string;
  workoutType: PoolMember['profile']['workoutType'];
  level: PoolMember['profile']['level'];
  womenOnly: boolean;
};

const toPoolMember = (
  p: ProfileDoc,
  u: { firstName: string; gender?: string | null; womenOnlyVerifiedAt?: Date | null },
): PoolMember => ({
  memberId: p.memberId.toString(),
  firstName: u.firstName,
  gender: u.gender ?? null,
  womenOnlyVerified: !!u.womenOnlyVerifiedAt,
  profile: {
    goal: p.goal,
    usualSlot: p.usualSlot,
    workoutType: p.workoutType,
    level: p.level,
    womenOnly: p.womenOnly,
  },
});

/** Opted-in, active, eligible members. Never selects phone or email. */
export async function loadPool(now: Date): Promise<PoolMember[]> {
  const profiles = await BuddyProfile.find({ optedIn: true }).lean();
  if (profiles.length === 0) return [];
  const users = await User.find(
    { _id: { $in: profiles.map((p) => p.memberId) }, role: 'member', status: 'active' },
    {
      firstName: 1,
      gender: 1,
      dateOfBirth: 1,
      role: 1,
      status: 1,
      womenOnlyVerifiedAt: 1,
      buddyRestrictedAt: 1,
    },
  ).lean();
  const byId = new Map(users.map((u) => [u._id.toString(), u]));
  const today = todayIst(now);
  const out: PoolMember[] = [];
  for (const p of profiles) {
    const u = byId.get(p.memberId.toString());
    if (u && buddyEligibility(u, today).ok) out.push(toPoolMember(p, u));
  }
  return out;
}

/** The caller as a pool member, whether or not they are currently eligible; null without a profile. */
export async function loadMe(memberId: string): Promise<PoolMember | null> {
  const p = await BuddyProfile.findOne({ memberId }).lean();
  if (!p) return null;
  const u = await User.findById(memberId, {
    firstName: 1,
    gender: 1,
    womenOnlyVerifiedAt: 1,
  }).lean();
  return u ? toPoolMember(p, u) : null;
}

/**
 * Ranked candidates for a member. With forInvite, skips and pending invites are not excluded
 * (the invite rules decide those); blocks, matches and everything else still are.
 */
export async function rankFor(
  me: PoolMember,
  now: Date,
  opts: { forInvite?: boolean } = {},
): Promise<Ranked[]> {
  const id = me.memberId;
  const [blocks, skips, invites, matches, pool] = await Promise.all([
    Block.find({ $or: [{ blockerId: id }, { blockedId: id }] }).lean(),
    opts.forInvite ? [] : BuddySkip.find({ skipperId: id, until: { $gt: now } }).lean(),
    opts.forInvite
      ? []
      : BuddyInvite.find({
          $or: [{ fromId: id }, { toId: id }],
          status: { $in: ['pending', 'declined'] },
        }).lean(),
    BuddyMatch.find({ status: 'active', $or: [{ aId: id }, { bId: id }] }).lean(),
    loadPool(now),
  ]);
  const s = (x: Types.ObjectId) => x.toString();
  const exclusions = buildExclusions({
    meId: id,
    now,
    blocks: blocks.map((b) => ({ blockerId: s(b.blockerId), blockedId: s(b.blockedId) })),
    skips: skips.map((k) => ({
      skipperId: s(k.skipperId),
      skippedId: s(k.skippedId),
      until: k.until,
    })),
    invites: invites.map((i) => ({
      fromId: s(i.fromId),
      toId: s(i.toId),
      status: i.status,
      expiresAt: i.expiresAt,
      respondedAt: i.respondedAt,
    })),
    matches: matches.map((m) => ({ aId: s(m.aId), bId: s(m.bId), status: m.status })),
  });
  if (opts.forInvite) {
    // Matches are reported as already_matched by decideInvite, not hidden.
    for (const m of matches) exclusions.delete(s(m.aId) === id ? s(m.bId) : s(m.aId));
  }
  return rankCandidates({ me, pool, exclusions });
}
