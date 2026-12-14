import { loadEnv } from '../src/config/env';
import { runMediaSweep } from '../src/jobs/handlers/media-sweep';
import { connectDb, disconnectDb } from '../src/lib/db';
import { LocalDiskMediaStore } from '../src/services/media/local-store';

const env = loadEnv();
await connectDb(env.MONGODB_URI);
const r = await runMediaSweep(new Date(), {
  store: new LocalDiskMediaStore(env.MEDIA_DIR, env.mediaPublicBase),
});
console.log(
  `Media sweep: ${r.orphans} orphan(s), ${r.removed} removed, ${r.expiredStories} expired story file set(s), ${r.expiredMeals} expired meal photo(s).`,
);
await disconnectDb();
