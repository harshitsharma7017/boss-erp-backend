import mongoose from 'mongoose';
import { hashPassword } from '../lib/password';
import { CoverRule } from '../models/cover-rule';
import { Attendance } from '../models/attendance';
import { Notification } from '../models/notification';
import { PushSubscription } from '../models/push-subscription';
import { Request } from '../models/request';
import { RosterEntry } from '../models/roster-entry';
import { Settings } from '../models/settings';
import { ShiftType } from '../models/shift-type';
import { User } from '../models/user';
import { buildFixtures } from './fixtures';

export const DEFAULT_SEED_PASSWORD = 'BossFitness#2026';

/** Drops the connected database and inserts the QA test data (04 QA Test Plan, section 2). */
export async function runSeed(
  mediaBaseUrl: string,
  now = new Date(),
  password = DEFAULT_SEED_PASSWORD,
) {
  const f = buildFixtures(mediaBaseUrl, now);
  const db = mongoose.connection.db!;
  await db.dropDatabase();

  const { users, shiftTypes, coverRules, settings, rosterEntries, ...rest } = f;
  await Promise.all([
    User.syncIndexes(),
    ShiftType.syncIndexes(),
    Settings.syncIndexes(),
    CoverRule.syncIndexes(),
    RosterEntry.syncIndexes(),
    Request.syncIndexes(),
    Attendance.syncIndexes(),
    Notification.syncIndexes(),
    PushSubscription.syncIndexes(),
  ]);
  const passwordHash = await hashPassword(password); // one shared dev password for every user
  await User.insertMany(users.map(({ key: _key, ...u }) => ({ ...u, passwordHash })));
  await ShiftType.insertMany(shiftTypes);
  await Settings.insertMany(settings);
  await CoverRule.insertMany(coverRules);
  await RosterEntry.insertMany(rosterEntries);

  // Collections without Mongoose models yet are written with the native driver (TD-03 field names).
  for (const [name, docs] of Object.entries(rest)) {
    await db.collection(name).insertMany(docs as never[]);
  }
  await db.collection('blocks').createIndex({ blockerId: 1, blockedId: 1 }, { unique: true });
  await db.collection('posts').createIndex({ status: 1, createdAt: -1 });
  await db.collection('posts').createIndex({ channelId: 1, createdAt: -1 });
  await db.collection('reports').createIndex({ status: 1, createdAt: 1 });
  await db.collection('stories').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  return f;
}
