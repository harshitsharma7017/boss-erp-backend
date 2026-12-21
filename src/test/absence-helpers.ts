import type { Types } from 'mongoose';
import { Absence } from '../models/absence';
import { CheckIn } from '../models/check-in';
import { CheckInStats } from '../models/check-in-stats';
import { Membership } from '../models/membership';
import { Notification } from '../models/notification';
import { User } from '../models/user';
import { createUser } from './auth-helpers';
import { insertMembership } from './finance-helpers';

let seq = 0;
/** A member with an active membership from `start` to `end`, with an optional trainer. */
export async function absentMember(
  name: string,
  opts: {
    start: string;
    end: string;
    trainerId?: Types.ObjectId | string | null;
    status?: 'suspended';
  },
) {
  seq += 1;
  const u = await createUser('member', {
    email: `abs${seq}@boss.test`,
    firstName: name,
    phone: null,
    ...(opts.status ? { status: opts.status } : {}),
  });
  const m = await insertMembership(String(u._id), opts.end, {
    startDate: opts.start,
    trainerId: opts.trainerId ?? null,
  });
  return { user: u, id: String(u._id), membership: m };
}

export async function clearAbsences() {
  await Promise.all([
    Absence.deleteMany({}),
    CheckIn.deleteMany({}),
    CheckInStats.deleteMany({}),
    Membership.deleteMany({}),
    Notification.deleteMany({}),
    User.deleteMany({ email: /^abs\d+@/ }),
  ]);
}
