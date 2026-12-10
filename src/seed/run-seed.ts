import mongoose from 'mongoose';
import { hashPassword } from '../lib/password';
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

  const { users, ...rest } = f;
  await User.syncIndexes();
  const passwordHash = await hashPassword(password); // one shared dev password for every user
  await User.insertMany(users.map(({ key: _key, ...u }) => ({ ...u, passwordHash })));

  // Collections without Mongoose models yet are written with the native driver (TD-03 field names).
  for (const [name, docs] of Object.entries(rest)) {
    await db.collection(name).insertMany(docs as never[]);
  }
  await db.collection('shiftTypes').createIndex({ code: 1 }, { unique: true });
  await db.collection('rosterEntries').createIndex({ trainerId: 1, date: 1 }, { unique: true });
  await db.collection('blocks').createIndex({ blockerId: 1, blockedId: 1 }, { unique: true });
  await db.collection('posts').createIndex({ status: 1, createdAt: -1 });
  await db.collection('posts').createIndex({ channelId: 1, createdAt: -1 });
  await db.collection('reports').createIndex({ status: 1, createdAt: 1 });
  await db.collection('stories').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  return f;
}
