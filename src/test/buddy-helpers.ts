import type { Express } from 'express';
import type { Types } from 'mongoose';
import type request from 'supertest';
import type { BuddyProfileInput } from '../contract';
import { AuditLog } from '../models/audit-log';
import { Block } from '../models/block';
import { Report } from '../models/report';
import { Booking } from '../models/booking';
import { BuddyInvite, pairKey } from '../models/buddy-invite';
import { BuddyMatch } from '../models/buddy-match';
import { BuddyProfile } from '../models/buddy-profile';
import { BuddySkip } from '../models/buddy-skip';
import { Notification } from '../models/notification';
import { User } from '../models/user';
import { createUser, loginAs } from './auth-helpers';
import { send } from './roster-helpers';

type Agent = ReturnType<typeof request.agent>;
let seq = 0;

export const memberEmail = (name: string) => `${name.toLowerCase()}@boss.test`;

/** An adult active member by default. Pass dob: null for none; verified for women-only verification. */
export async function createMember(
  name: string,
  opts: {
    gender?: 'male' | 'female' | 'other' | null;
    dob?: string | null;
    verified?: boolean;
  } = {},
) {
  const user = await createUser('member', {
    firstName: name,
    email: memberEmail(name),
    phone: `+91970000${String(1000 + seq++)}`,
  });
  const gender = opts.gender === undefined ? 'male' : opts.gender;
  await User.updateOne(
    { _id: user._id },
    {
      ...(gender ? { gender } : { $unset: { gender: 1 } }),
      ...(opts.dob === null
        ? { $unset: { dateOfBirth: 1, ...(gender ? {} : { gender: 1 }) } }
        : { dateOfBirth: new Date(`${opts.dob ?? '1995-05-05'}T00:00:00Z`) }),
      ...(opts.verified ? { womenOnlyVerifiedAt: new Date() } : {}),
    },
  );
  return user;
}

export const PROFILE: BuddyProfileInput = {
  goal: 'muscle_gain',
  usualSlot: '18:30',
  workoutType: 'weights',
  level: 'intermediate',
  bio: '',
  womenOnly: false,
  consent: true,
};

export async function memberAgent(app: Express, name: string) {
  return loginAs(app, 'member', memberEmail(name));
}

export async function optIn(agent: Agent, profile: Partial<BuddyProfileInput> = {}) {
  return send(agent, 'put', '/api/buddy/profile', { ...PROFILE, ...profile });
}

/** Creates the member and their profile straight in the database (no HTTP). */
export async function seedProfile(
  name: string,
  profile: Partial<BuddyProfileInput> = {},
  opts: Parameters<typeof createMember>[1] = {},
) {
  const user = await createMember(name, opts);
  const p = { ...PROFILE, ...profile };
  await BuddyProfile.create({
    memberId: user._id,
    goal: p.goal,
    usualSlot: p.usualSlot,
    workoutType: p.workoutType,
    level: p.level,
    bio: p.bio,
    womenOnly: p.womenOnly,
    consentAt: new Date(),
    consentVersion: 'buddy-v1',
  });
  return user;
}

/** A mutable clock for createApp({ clock }). */
export function testClock(start = new Date()) {
  let now = start;
  const clock = () => now;
  return Object.assign(clock, {
    set: (d: Date) => (now = d),
    advance: (ms: number) => (now = new Date(now.getTime() + ms)),
  });
}

/** Creates the buddy indexes (call once in beforeAll). */
export async function syncBuddyIndexes() {
  await Promise.all([
    BuddyProfile.syncIndexes(),
    BuddySkip.syncIndexes(),
    BuddyInvite.syncIndexes(),
    BuddyMatch.syncIndexes(),
    Block.syncIndexes(),
    Booking.syncIndexes(),
    Report.syncIndexes(),
  ]);
}

/** Empties users and every buddy collection (call in beforeEach). */
export async function clearBuddy() {
  await Promise.all([
    User.deleteMany({}),
    BuddyProfile.deleteMany({}),
    BuddySkip.deleteMany({}),
    BuddyInvite.deleteMany({}),
    BuddyMatch.deleteMany({}),
    Block.deleteMany({}),
    Booking.deleteMany({}),
    Report.deleteMany({}),
    AuditLog.deleteMany({}),
    Notification.deleteMany({}),
  ]);
}

/** An active match between two members, created straight in the database. */
export async function matchUp(
  a: { _id: Types.ObjectId; id: string },
  b: { _id: Types.ObjectId; id: string },
) {
  const [x, y] = a.id < b.id ? [a, b] : [b, a];
  return BuddyMatch.create({
    aId: x._id,
    bId: y._id,
    pairKey: pairKey(a.id, b.id),
    inviteId: x._id,
    celebratedBy: [a._id, b._id],
  });
}
