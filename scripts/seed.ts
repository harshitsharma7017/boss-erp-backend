import { loadEnv } from '../src/config/env';
import { connectDb, disconnectDb } from '../src/lib/db';
import { DEFAULT_SEED_PASSWORD, runSeed } from '../src/seed/run-seed';
import { LocalDiskMediaStore } from '../src/services/media/local-store';
import { USERS } from '../src/seed/fixtures/users';

const env = loadEnv();
if (env.NODE_ENV === 'production')
  throw new Error('Refusing to seed (drops the database) in production');

await connectDb(env.MONGODB_URI);
const f = await runSeed(
  new LocalDiskMediaStore(env.MEDIA_DIR, env.mediaPublicBase),
  new Date(),
  env.SEED_PASSWORD ?? DEFAULT_SEED_PASSWORD,
);
console.log(
  `Seeded ${f.users.length} users, ${f.rosterEntries.length} roster entries, ${f.posts.length} posts, ${f.stories.length} stories.`,
);
console.log('Test accounts (password is SEED_PASSWORD from .env):');
for (const u of USERS) console.log(`  ${u.role.padEnd(8)} ${u.firstName.padEnd(8)} ${u.email}`);
await disconnectDb();
