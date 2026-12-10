import { loadEnv } from '../src/config/env';
import { connectDb, disconnectDb } from '../src/lib/db';
import { runSeed } from '../src/seed/run-seed';
import { USERS } from '../src/seed/fixtures/users';

const env = loadEnv();
if (env.NODE_ENV === 'production')
  throw new Error('Refusing to seed (drops the database) in production');

await connectDb(env.MONGODB_URI);
const f = await runSeed(env.MEDIA_BASE_URL);
console.log(
  `Seeded ${f.users.length} users, ${f.rosterEntries.length} roster entries, ${f.posts.length} posts, ${f.stories.length} stories.`,
);
console.log('Test accounts (dev OTP code is OTP_DEV_CODE from .env):');
for (const u of USERS) console.log(`  ${u.role.padEnd(8)} ${u.firstName.padEnd(8)} ${u.phone}`);
await disconnectDb();
